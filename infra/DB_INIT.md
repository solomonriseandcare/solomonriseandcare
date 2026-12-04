# Initialising the production database from AWS CloudShell

This builds the production database once: `db/roles.sql`, then `db/schema.sql` and
`db/seed.sql`, and `db/seed-demo.sql` for the demo (build spec §17.4). You run it from a
CloudShell VPC environment, because the RDS instance is in private subnets and accepts
connections only from `app-sg` and `cloudshell-sg`. The same bundle later changes the
built database in place, one migration file at a time: see
[Applying a migration](#applying-a-migration).

Do this after the RDS instance `srca-prod-db` is available and **before the first app
deploy**. The app writes to its tables when it starts, so it cannot run on an empty
database.

It takes about 30 minutes. Most of that is waiting for CloudFormation.

## Contents

- [How it works](#how-it-works)
- [Before you start](#before-you-start)
- [Step 1. Regular CloudShell: upload the bundle and check the app secret](#step-1-regular-cloudshell-upload-the-bundle-and-check-the-app-secret)
- [Step 2. Regular CloudShell: look up the IDs](#step-2-regular-cloudshell-look-up-the-ids)
- [Step 3. Regular CloudShell: create the temporary endpoints and stage the files](#step-3-regular-cloudshell-create-the-temporary-endpoints-and-stage-the-files)
- [Step 4. Create the CloudShell VPC environment](#step-4-create-the-cloudshell-vpc-environment)
- [Step 5. VPC environment: download, unpack and check](#step-5-vpc-environment-download-unpack-and-check)
- [Step 6. VPC environment: initialise](#step-6-vpc-environment-initialise)
- [Step 7. Clean up](#step-7-clean-up)
- [Running it again safely](#running-it-again-safely)
- [Later: demo data and password rotation](#later-demo-data-and-password-rotation)
- [Applying a migration](#applying-a-migration)
- [Fallback: no Secrets Manager endpoint](#fallback-no-secrets-manager-endpoint)
- [Troubleshooting](#troubleshooting)
- [How this was tested](#how-this-was-tested)

## How it works

### What CloudShell allows

These facts come from the AWS documentation (checked December 2026):

| Fact | Source |
|---|---|
| A VPC environment gets no public IP. It reaches the internet only from a private subnet with a NAT gateway. Our VPC has no NAT gateway (§17.2), so the environment has no internet: nothing can be downloaded or `npm install`ed there. | [Using CloudShell in Amazon VPC](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html) |
| **Actions > Upload file** and **Download file** are not available in VPC environments. | same page |
| A VPC environment has no persistent storage. Its `$HOME` is deleted when it times out (20 to 30 minutes without input) or is deleted. It is not the regular environment's home directory, so a file cannot be handed over through `$HOME`. | same page; [Service quotas and restrictions](https://docs.aws.amazon.com/cloudshell/latest/userguide/limits.html) |
| Node.js, the AWS CLI, `psql`, `zip` and `unzip` are preinstalled. | [Compute environment](https://docs.aws.amazon.com/cloudshell/latest/userguide/vm-specs.html) |
| Up to five security groups per VPC environment, and two VPC environments per IAM principal. | [Using CloudShell in Amazon VPC](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html) |
| An interface endpoint with private DNS answers for the service's public name for **every** resource in the VPC. | [Access AWS services through AWS PrivateLink](https://docs.aws.amazon.com/vpc/latest/privatelink/privatelink-access-aws-services.html) |

An AWS CLI call from the VPC environment (S3, Secrets Manager) needs a network path to
that service. Without a NAT gateway, that path is a VPC endpoint.

### The design

1. **One zip carries everything.** `npm run bundle:db` writes `dist/srca-db-init.zip`:
   `scripts/db-init.mjs`, the SQL files (with `db/migrations/`), the RDS certificate bundle
   (`certs/rds-global-bundle.pem`), this file, the endpoints template, and a copy of
   `pg` with its runtime dependencies. It runs with plain `node` and needs no network
   except to the database and Secrets Manager. `psql` is also preinstalled, but the Node
   script does what psql cannot do safely here: run all the files in one transaction,
   refuse a second run, and read the passwords without anyone typing or seeing them.
2. **The zip travels through S3.** You upload it to the regular CloudShell, copy it to a
   private bucket, and download it in the VPC environment through an **S3 gateway
   endpoint**. Gateway endpoints have no charge.
3. **The passwords never leave Secrets Manager in readable form.** `db-init` reads the
   RDS-managed master secret and `srca/prod/db-app` itself, by calling the AWS CLI and
   keeping the output in memory. It reaches Secrets Manager through a temporary
   **Secrets Manager interface endpoint**. No password is shown on screen, written to a
   file, put in shell history or exported as a variable. `srca_app`'s password goes to
   Postgres as a SCRAM-SHA-256 verifier (a salted hash), so it cannot appear in the
   database's statement log either.
4. **The endpoint is used by name, with private DNS off.** With private DNS on, the
   Elastic Beanstalk instances in the same VPC would also be sent to this endpoint for
   Secrets Manager, and its security group (CloudShell only) would block them while
   they fetch their environment secrets at boot. So `db-init.env` sets
   `AWS_ENDPOINT_URL_SECRETS_MANAGER` to the endpoint's own DNS name, and only
   `db-init` uses it.
5. **Both endpoints live in one temporary stack**, `srca-prod-dbinit-endpoints`
   (`infra/db-init-endpoints.yaml`). You delete it when you finish.

**Cost.** The interface endpoint is billed for each hour it exists in each Availability
Zone, plus US$0.01 per GB processed. Partial hours count as full hours. The AWS
PrivateLink pricing page uses US$0.01 per hour as its example rate; check the Sydney
rate there. The stack puts the endpoint in one AZ only, so a one-hour session costs a
few cents. The S3 gateway endpoint and the CloudShell VPC environment have no charge.

### Options considered

| Option | Why not chosen |
|---|---|
| Read the secrets in the regular CloudShell and pass them in a mode-600 file through `$HOME` | The two environments do not share `$HOME`, so the file never arrives. |
| Download a secrets file and upload it to the VPC environment | Upload is not available in VPC environments. It would also leave the master password on a laptop disk. |
| Copy the secrets into the S3 bucket next to the zip | Leaves copies of the master password outside Secrets Manager, where rotation and access logging do not cover them. |
| Copy each password from the Secrets Manager console and paste it at `db-init`'s hidden prompt | Works with no hourly cost, but the master password is shown on screen and passes through the clipboard. Kept as the [fallback](#fallback-no-secrets-manager-endpoint). |
| A temporary NAT gateway | Costs more (hourly, per GB, and a public IPv4 address) and opens the private subnet to the whole internet. |

### What db-init guarantees

- TLS to RDS, with the server certificate and host name verified against
  `certs/rds-global-bundle.pem` (`rejectUnauthorized: true`). It will not connect
  without TLS unless the host is `localhost`.
- It **refuses** to run if the database already has any table, view or sequence (exit
  code 2). A refused run changes nothing.
- It runs `roles.sql`, sets `srca_app`'s password, then runs `schema.sql`, `seed.sql`
  (and `seed-demo.sql`) in **one transaction**. Each file's own `BEGIN` and `COMMIT`
  are blanked out first (`scripts/lib/sqltx.mjs`). If anything fails, Postgres rolls
  everything back, including the roles, and you can run the same command again.
- Files run the way `npm run db:reset` runs them locally (`scripts/lib/dbsetup.mjs`):
  `roles.sql` as the connecting user, the schema and seeds under `SET ROLE srca_owner`.
  The RDS master user is not a superuser. `roles.sql` grants it membership in
  `srca_owner` (`INHERIT TRUE, SET TRUE`), which lets it `SET ROLE srca_owner`.
  `db-init` checks afterwards that `srca_owner` owns every table, view and sequence.
- After the commit it signs in as `srca_app` with the password from the secret, to
  prove the app will be able to log in.
- `--migrate <file>` applies one file from `db/migrations/` to a database that is
  already built, in one transaction under `SET ROLE srca_owner`, and records it in
  `schema_migrations`. It refuses a file that is already recorded there, so a migration
  can never run twice ([Applying a migration](#applying-a-migration)).

## Before you start

This is step (e) of [`README.md`](README.md). Steps (a) to (d) there come first:

- The network stack `srca-prod-network` exists (`infra/vpc.yaml`).
- The RDS instance `srca-prod-db` is **Available**: PostgreSQL 17, initial database
  name `srca`, master user `srca_master`, in the DB subnet group
  `srca-prod-db-subnets`, with security group `srca-prod-db-sg`, and the master
  password managed by RDS in Secrets Manager.
- The secret `srca/prod/db-app` exists.
- On your laptop, in the repository: `npm ci`, then `npm run bundle:db`. Keep the
  `sha256` line it prints.
- You are signed in to the AWS console with the admin role, in **Asia Pacific (Sydney)
  ap-southeast-2**.

All commands are for bash in CloudShell. Paste one block at a time. None of them prints
a password.

## Step 1. Regular CloudShell: upload the bundle and check the app secret

1. Open CloudShell from the console toolbar. Use the normal environment (its tab is
   named after the Region), not a VPC environment.
2. Choose **Actions > Upload file** and upload `dist/srca-db-init.zip`.
3. Unpack it and compare the checksum with the one `npm run bundle:db` printed:

```bash
cd ~
sha256sum srca-db-init.zip
rm -rf srca-db-init && unzip -q srca-db-init.zip -d srca-db-init && ls srca-db-init
```

4. Check that the app's database secret exists. [`README.md`](README.md) step (c)
   creates it; this prints its name and nothing else:

```bash
aws secretsmanager describe-secret --secret-id srca/prod/db-app --query Name --output text
```

The secret's `username` must be `srca_app`, and its password at least 16 printable
characters without spaces (step (c) makes 40 letters and digits). `db-init` refuses
anything else.

## Step 2. Regular CloudShell: look up the IDs

Look up what the later steps need. None of these values is secret. Stay in this
CloudShell tab until step 3 is done, so the variables stay set.

```bash
REGION=ap-southeast-2
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="srca-prod-dbinit-${ACCOUNT_ID}"
PRIVATE_SUBNET=$(aws cloudformation describe-stacks --region "$REGION" --stack-name srca-prod-network \
  --query "Stacks[0].Outputs[?OutputKey=='PrivateSubnet1Id'].OutputValue" --output text)
PRIVATE_RT=$(aws ec2 describe-route-tables --region "$REGION" \
  --filters "Name=association.subnet-id,Values=${PRIVATE_SUBNET}" \
  --query 'RouteTables[0].RouteTableId' --output text)
DB_HOST=$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier srca-prod-db \
  --query 'DBInstances[0].Endpoint.Address' --output text)
MASTER_SECRET_ARN=$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier srca-prod-db \
  --query 'DBInstances[0].MasterUserSecret.SecretArn' --output text)
printf '%-14s %s\n' account "$ACCOUNT_ID" bucket "$BUCKET" subnet "$PRIVATE_SUBNET" \
  "route table" "$PRIVATE_RT" "db host" "$DB_HOST" "master secret" "$MASTER_SECRET_ARN"
```

Check the output. The account must be `366622680836`. The subnet starts with `subnet-`,
the route table with `rtb-`, the host ends in `.ap-southeast-2.rds.amazonaws.com`, and the
master secret is an ARN containing `secret:rds!db-`. If any value is empty or `None`,
stop and fix that first (for example, the instance is not available yet, or it was
created without managed master credentials).

## Step 3. Regular CloudShell: create the temporary endpoints and stage the files

The **hourly charge starts here**.

```bash
aws cloudformation deploy --region "$REGION" \
  --stack-name srca-prod-dbinit-endpoints \
  --template-file ~/srca-db-init/infra/db-init-endpoints.yaml \
  --parameter-overrides EnvironmentName=srca-prod SubnetId="$PRIVATE_SUBNET" \
    PrivateRouteTableId="$PRIVATE_RT" BundleBucket="$BUCKET" \
  --no-fail-on-empty-changeset
SM_ENDPOINT=$(aws cloudformation describe-stacks --region "$REGION" --stack-name srca-prod-dbinit-endpoints \
  --query "Stacks[0].Outputs[?OutputKey=='SecretsManagerEndpointDnsName'].OutputValue" --output text)
aws cloudformation describe-stacks --region "$REGION" --stack-name srca-prod-dbinit-endpoints \
  --query 'Stacks[0].StackStatus' --output text
echo "Secrets Manager endpoint: $SM_ENDPOINT"
```

`deploy` waits until the stack is complete (about 2 to 3 minutes). The status must be
`CREATE_COMPLETE` (or `UPDATE_COMPLETE` if you ran it before), and the endpoint name
looks like `vpce-0abc…-xyz.secretsmanager.ap-southeast-2.vpce.amazonaws.com`.

The stack creates:

- `srca-prod-dbinit-endpoint-sg`: allows HTTPS (443) in from `srca-prod-cloudshell-sg` only.
- A Secrets Manager interface endpoint in `srca-prod-private-1`, with private DNS off.
  Its policy allows only `secretsmanager:GetSecretValue` on this account's secrets.
- An S3 gateway endpoint on the private route table. Its policy allows only
  `s3:GetObject` on the bundle bucket.

Now write the settings file, create a private bucket, and copy the zip and the settings
file to it. New buckets block public access and encrypt objects by default; the
`put-public-access-block` line makes that explicit.

```bash
cat > ~/db-init.env <<EOF
DB_HOST='${DB_HOST}'
DB_PORT='5432'
DB_NAME='srca'
SRCA_MASTER_SECRET_ID='${MASTER_SECRET_ARN}'
SRCA_APP_SECRET_ID='srca/prod/db-app'
AWS_REGION='${REGION}'
AWS_DEFAULT_REGION='${REGION}'
EOF
case "$SM_ENDPOINT" in vpce-*) echo "AWS_ENDPOINT_URL_SECRETS_MANAGER='https://${SM_ENDPOINT}'" >> ~/db-init.env ;; esac
cat ~/db-init.env
aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null || aws s3api create-bucket --bucket "$BUCKET" \
  --region "$REGION" --create-bucket-configuration LocationConstraint="$REGION" --query Location --output text
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3 cp ~/srca-db-init.zip "s3://${BUCKET}/srca-db-init.zip"
aws s3 cp ~/db-init.env "s3://${BUCKET}/db-init.env"
```

`db-init.env` holds no secrets: host names, the master secret's ARN and the endpoint
name. The values are in single quotes. That matters: the master secret's name contains
`!`, which bash would otherwise try to expand.

## Step 4. Create the CloudShell VPC environment

In the CloudShell window:

1. Choose the **+** icon, then **Create VPC environment**.
2. **Name**: `srca-dbinit`
3. **Virtual private cloud (VPC)**: `srca-prod-vpc`
4. **Subnet**: `srca-prod-private-1`. It must be the subnet printed as `subnet` in step 2:
   its route table has the S3 route, and the Secrets Manager endpoint is in its
   Availability Zone.
5. **Security group**: `srca-prod-cloudshell-sg` only. `srca-prod-db-sg` accepts
   PostgreSQL from this group, and the endpoint's group accepts HTTPS from it.
6. Choose **Create**. A new tab opens. Its prompt shows a private address in
   `10.42.10.0/24`. You can also run `echo $CLOUDSHELL_PRIVATE_IPV4`.

## Step 5. VPC environment: download, unpack and check

In the **VPC environment's tab**:

```bash
cd ~
aws s3 cp --region ap-southeast-2 s3://srca-prod-dbinit-366622680836/srca-db-init.zip .
aws s3 cp --region ap-southeast-2 s3://srca-prod-dbinit-366622680836/db-init.env .
sha256sum srca-db-init.zip
rm -rf srca-db-init && unzip -q srca-db-init.zip -d srca-db-init && cd srca-db-init
set -a; . ../db-init.env; set +a
node --version
node scripts/db-init.mjs --check
```

The checksum must match step 1. Node must be version 20 or later. `--check` connects,
reports, and changes nothing. On a new instance it prints something like this:

```
SRCA database initialiser
  Target: database srca on srca-prod-db.xxxxxxxxxxxx.ap-southeast-2.rds.amazonaws.com:5432, TLS verified with certs/rds-global-bundle.pem
  Mode:   check only (changes nothing)
  Reading the master user's secret from Secrets Manager (arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:rds!db-…)
    through https://vpce-0abc…-xyz.secretsmanager.ap-southeast-2.vpce.amazonaws.com
  Connected as srca_master to PostgreSQL 17.x over TLSv1.3
  Roles: srca_owner missing, srca_app missing, srca_readonly missing
  Empty: ready for db-init
Done in 1.4 s.
```

## Step 6. VPC environment: initialise

For the course demo, load the example data too:

```bash
node scripts/db-init.mjs --seed-demo
```

For a production database without example data:

```bash
node scripts/db-init.mjs
```

The demo data is labelled as example data on the public site, and the
`show_example_data` setting (§9.13) hides all of it at once at launch.

### What success looks like

```
SRCA database initialiser
  Target: database srca on srca-prod-db.xxxxxxxxxxxx.ap-southeast-2.rds.amazonaws.com:5432, TLS verified with certs/rds-global-bundle.pem
  Mode:   initialise with roles.sql, schema.sql, seed.sql, seed-demo.sql
  Reading the master user's secret from Secrets Manager (arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:rds!db-…)
    through https://vpce-0abc…-xyz.secretsmanager.ap-southeast-2.vpce.amazonaws.com
  Reading srca_app's secret from Secrets Manager (srca/prod/db-app)
  Connected as srca_master to PostgreSQL 17.x over TLSv1.3
  The database is empty
  Running db/roles.sql
  Setting srca_app's password (sent as a SCRAM-SHA-256 verifier, never in plain text)
  Running db/schema.sql as srca_owner
  Running db/seed.sql as srca_owner
  Running db/seed-demo.sql as srca_owner
  Checked: 115 tables, views and sequences, all owned by srca_owner
  Committing
  Checking that srca_app can sign in with the password from its secret
    ok: signed in as srca_app over TLSv1.3, read 4 rows from roles, no CREATE right
Done in 3.2 s. The database is ready; the app connects as srca_app.
```

The count (115 at the time of writing) grows if the schema grows. The exit code is 0
(`echo $?`). Any line starting with `db-init failed:` or `Refused:` means it did not
succeed; see [Running it again safely](#running-it-again-safely).

## Step 7. Clean up

Do this as soon as step 6 succeeds. It stops the endpoint's hourly charge.

1. In the **VPC environment's tab**, remove the files, then choose **Actions > Delete**
   to delete the `srca-dbinit` environment:

```bash
cd ~ && rm -rf srca-db-init srca-db-init.zip db-init.env
```

2. In the **regular CloudShell tab**:

```bash
REGION=ap-southeast-2
BUCKET="srca-prod-dbinit-$(aws sts get-caller-identity --query Account --output text)"
aws cloudformation delete-stack --region "$REGION" --stack-name srca-prod-dbinit-endpoints
aws cloudformation wait stack-delete-complete --region "$REGION" --stack-name srca-prod-dbinit-endpoints \
  && echo "endpoints deleted"
aws s3 rm "s3://${BUCKET}" --recursive
aws s3api delete-bucket --region "$REGION" --bucket "$BUCKET" && echo "bucket deleted"
rm -f ~/db-init.env
```

Both `deleted` lines must appear. You can keep `~/srca-db-init.zip` in the regular
CloudShell for a later run; it holds no secrets.

## Running it again safely

- **A refused run** (`Refused: The database "srca" already has N tables ...`, exit
  code 2) changed nothing. The database is already initialised. Do not try to force it.
- **A failed run** (`db-init failed: ...`, exit code 1) changed nothing either when the
  message ends with "Nothing was changed in the database". The whole run is one
  transaction. Fix the cause and run the same command again.
- The one step after the commit is the `srca_app` sign-in check. If only that fails,
  the message says the changes were committed. Check the `srca/prod/db-app` secret,
  then run `node scripts/db-init.mjs --sync-app-password`.
- **If the VPC environment timed out** (20 to 30 minutes without input), its home
  directory is gone. Repeat step 5; the files stay in S3 until step 7.
- **Two people at once**: `db-init` takes a lock, so the second run waits, then sees
  the tables and refuses.
- Never run `npm run db:reset` against production. It drops the database. It refuses
  when `NODE_ENV=production`, and it cannot reach RDS from a laptop anyway.

## Later: demo data and password rotation

Both need the endpoints and a VPC environment again: repeat steps 2 to 5, run the
command, then step 7.

- **Add the demo data to an initialised database without real projects:**
  `node scripts/db-init.mjs --seed-demo-only` (the whole of `seed-demo.sql`). It skips
  rows that already exist, so a second run adds nothing. **On production, only**
  `node scripts/db-init.mjs --seed-demo-only --phase 10` (the example projects), as in
  "Applying a migration", step 7. Never phase 9 or the whole file there: phase 9 would
  publish example text on SRCA's own indicators. The runner refuses both on a database
  with real projects (exit code 2, nothing changed).
- **Rotate `srca_app`'s password:** follow [`README.md`](README.md) step (l). In short:
  put a new value in `srca/prod/db-app`, then run
  `node scripts/db-init.mjs --sync-app-password` here, then restart the app servers
  (`aws elasticbeanstalk restart-app-server --environment-name srca-prod`). Elastic
  Beanstalk reads secrets only when an instance boots, on `update-environment` and on
  `restart-app-server`, so running instances keep the old password until the restart.
  New database connections fail between the last two steps, so do them back to back.

The RDS-managed master secret rotates on its own schedule. `db-init` reads its current
value every time, so rotation needs no action here.

## Applying a migration

Once the database holds real accounts and content it is never rebuilt. A later change
to `db/schema.sql` (or to the reference rows of `db/seed.sql`) ships as a file in
`db/migrations/`, and `db-init --migrate` applies it to the live database once.

### What `--migrate` does

- It connects exactly as the other modes do: TLS verified against the RDS CAs, the
  master user's password read from its secret, nothing printed.
- It refuses (exit code 2, nothing changed) a database that is not initialised, and a
  file whose name is already in `schema_migrations`. It accepts only files in the
  bundle's `db/migrations/` named like `2026-12-01-what-it-does.sql`.
- In **one transaction**, under `SET ROLE srca_owner` (so every object keeps its
  owner): it creates `schema_migrations` if it is missing, runs the file (its own
  `BEGIN`/`COMMIT` blanked out, as for the other files), records the file's name,
  SHA-256, time and the master user, and checks that `srca_owner` still owns every
  table, view and sequence. If anything fails, Postgres rolls all of it back and the
  message ends "Nothing was changed in the database".
- `schema_migrations` belongs to `srca_owner`. `srca_app` has no rights on it (the app
  never reads it); `srca_readonly` may read it. `--check` lists what it holds.
- It never reads `srca/prod/db-app` and never changes a password.

### The migrations

| File | Changes a database built from | What it does |
|---|---|---|
| `2026-12-01-after-4af5c83.sql` | commit `4af5c83`, the production build of 2026-12-01 | Adds `metric_definitions.public_order` (0 for existing rows), `inquiries.ways_to_give`, `applications.kind` (`'application'` for existing rows) and `applications.work_link`, each with its CHECK; makes the four funding columns of `applications` optional and adds the two CHECKs that tie them to `kind`; grants `srca_readonly` the two new `applications` columns. It does not touch settings (the seed's new `require_mfa_for_field` default is already set in production), content or example data, so `db/seed-demo.sql`'s new example rows (2 example open problems with 5 rubric criteria, 1 contact, 2 example applications, 2 milestones, 1 progress report) are not added. Example data is still on when it runs (`show_example_data` is seeded true, and `require_mfa_for_field` is the only setting the team changed); `scripts/load-srca-projects.mjs` turns it off right after the deploy. If those example rows are wanted before that, `node scripts/db-init.mjs --seed-demo-only` from the new bundle adds only them (safe to run twice). The header of the file lists every difference and how it was found. |
| `2026-12-01-individual-donor-label.sql` | any database seeded before it (production) | Renames the "Donor" inquiry type to "Individual donor" (key `donor` unchanged), only while it still holds the seed's "Donor". One reference row, no structure. Apply after `2026-12-01-after-4af5c83.sql`. |
| `2026-12-01-p9-view-grants.sql` | any database built before phase 9 (production) | Phase 9's only database change: takes `INSERT, UPDATE, DELETE` on every view away from `srca_app`, with the same loop over the catalog as `db/schema.sql` (DECISIONS §53). On production that removes the two grants the old list of view names missed, on `v_pillar_metric_entries` and `v_pillar_results`, which neither view could be written through anyway; `SELECT` on the views and every grant on a table stay as they are. Privileges only: no structure, no rows. It replaces the revoke by hand in `docs/RUNBOOK.md`'s launch checklist (if that was run, this changes nothing and is still recorded). The app works the same before and after, so it can run before or after the deploy; apply it after `2026-12-01-individual-donor-label.sql`. |
| `2026-12-01-website-image-framing.sql` | any database built before it (production) | Adds `focal_x` and `focal_y` (nullable smallints, 0–100, both or neither) to `content_versions` (a page's framing of a picture) and `media` (a picture's own framing) for image framing (DECISIONS §62). No row changes; null keeps every picture as it was. The old app keeps working. Apply after `2026-12-01-p9-view-grants.sql`, before deploying the app that reads the columns (the admin decluttering release, PR #8). The next one to apply on production. |
| `2026-12-02-admin-field-redesign.sql` | any database built before it (production) | The admin and field app redesign's data model, in one transaction (its header lists all 31 items): `users.phone`, `last_seen_at`, `last_seen_app`; new tables `user_preferences`, `project_indicators`, `field_help_messages`, `field_help_replies`, `crm_contact_emails`, `crm_contact_phones`, `page_view_counts`, `aws_cost_cache`, `aws_cost_fetches`; `projects.exact_lat`/`exact_lon`/`address` (staff only) with the trigger that keeps the public point = the exact spot rounded to 2 decimals, and `progress_mode`/`goal_metric_id`/`goal_target`/`goal_date`; `retired_at` on tags and indicators; `field_reports` gains the `photos` entry type, `about_name` and "a sent-back entry has a reason" (any without one gets a placeholder reason first); `media` kind `help_picture` (always private); the website editor's staged list columns; `crm_records.notes`, the CRM address lists filled from `crm_contacts` and the function `srca_crm_merge` (EXECUTE for `srca_app` only); the `crm_contacts_needs_email_or_phone` CHECK dropped; `v_public_metrics` without retired indicators and the new view `v_project_goal_progress`; `srca_today()` falls back to `Pacific/Guadalcanal`. Data: each project's indicators, once, while the table is empty (item 10, three sources): the numbers its active check-in rules ask for, plus the numbers those rules' entry types imply (People served; for business numbers, local employees, hours worked, monthly revenue and progress toward self-sustaining), Required only when the number does not add up; then, after those and never Required, every other number the project already has in an approved, non-example entry (the baseline figures `scripts/load-srca-projects.mjs` recorded, so school fees, wash stations, food support, local building crews and microloans can record SRCA's headline numbers on the Entry form; DECISIONS §97). Then settings: `staff_time_zone` to `Pacific/Guadalcanal` (only while it is the seed's `America/Denver`), and `show_example_data` and `require_publish_approval` to false and `business_days` to Monday-Friday **whatever their value** (the brief fixes them; this deliberately overrides the usual "only while it holds the seed's value" rule), plus the email signature rows when missing. The old app keeps working (every new CHECK holds for what it writes). Apply after `2026-12-01-website-image-framing.sql`, before deploying the redesign. The file was amended before production applied it (the third indicator source, DECISIONS §97): `--migrate` must print `sha256 c4f192dd…`; a bundle that prints `32cf16ca…` is from before that change, so build the bundle again from the release commit. |
| `2026-12-02-team-inbox.sql` | a database with `2026-12-02-admin-field-redesign.sql` | Sets the team inbox (`notification_email`) to `contact@solomonriseandcare.org`, only while it is unset. One settings row. **Apply only once Julian has confirmed that mailbox exists and receives mail**: from that moment every staff notification goes there, and bounces count against SES. Until then the app sends staff notifications to nobody extra, exactly as today. |
| `2026-12-03-users-last-seen-updated-at.sql` | a database with `2026-12-02-admin-field-redesign.sql` | Recreates the trigger `users_set_updated_at` so a write of only the last-active columns (`users.last_seen_at`, `last_seen_app`, written every few minutes while someone works) leaves `users.updated_at` alone; any other change moves it as before. Without it, Data → Tables (whose optimistic lock is `updated_at`) refuses an admin's edit of anyone active meanwhile, and "Last changed" shows activity, not edits. No data change. Apply it right after the redesign file, **before deploying the redesign**: the new app checks this trigger when it starts and refuses to start without it (`missingTriggers()` in `server.js`, DECISIONS §97). The old app never writes those columns, so it runs on the changed trigger as before. The file's own header still says "before or after deploying the redesign": that was written before the start-up check, and the header was left as it is (this table and DECISIONS §97 are the correction). A separate file because the 2026-12-02 file was already committed and applied locally. |
| `2026-12-04-final-polish.sql` | a database with `2026-12-02-admin-field-redesign.sql` and `2026-12-03-users-last-seen-updated-at.sql` (it refuses to run without either, and changes nothing) | The final polish's data model (DECISIONS §101 to §149; its header lists every item): project drafts and Recently deleted (`projects.is_draft`, `deleted_at`, `deleted_by`, `deleted_was_published`, `deleted_pin_id`, with two CHECKs that keep drafts and deleted projects unpublished); archived inquiries and contacts; `crm_contacts.newsletter_opt_in_source` and `newsletter_opt_in_by`; `crm_notes.board_only`; read and pinned field help messages; four columns on `public_documents`; new tables `field_help_reply_drafts`, `project_followers`, `email_suppressions`, `quarterly_reports`, `ai_requests` and `share_click_counts`; the index `ix_audit_log_unknown_signin`; eleven views replaced; the settings row `show_example_projects` = false. Apply it right after the 2026-12-03 file, **before deploying the final polish**: the new app refuses to start without its 27 columns and the trigger `field_reports_self_approval_admin_only` (`missingColumns()` and `missingTriggers()` in `server.js`). One transaction, with its own `lock_timeout` of 2 s. It takes ACCESS EXCLUSIVE on 12 views and 9 tables at once, so while pages are being read it can stop with `canceling statement due to lock timeout` or `deadlock detected`: nothing was changed. After `deadlock detected` run it again at once, up to five times; after a lock timeout, find the blocking session first and wait a minute between tries ("When" and "Before each file, and if one hangs", below). `--migrate` must print `sha256 8de8b46f8b2cb4dee477dd44e473b449554bdcf608da2710c9654770ff582ece`. The old app keeps working on it (5bd0a58 rehearsed, it refuses self-approval in its own code). Nothing drops a table or column, deletes a row or changes a type, but some of it **cannot simply be undone**: the CHECK `field_reports_no_self_approval` becomes the trigger, which lets an **admin approve their own entry** (once one has, the CHECK can only come back as NOT VALID); two existing CHECKs widen (`email_log` status gains `suppressed` and `held`; the `public_documents` category gains `financial_statement` and `donor_report`), and narrowing either again fails once rows use the new values (the new table `share_click_counts` allows `linkedin` from the start); the eleven views keep their columns, but the old definitions survive only in older commits' `db/schema.sql`, and their meaning changes for the old app too (drafts and deleted projects leave the public numbers, and example projects show only while `show_example_projects` is on); writes on every view are revoked from `srca_app`. Its three data updates write only the columns it adds (`newsletter_opt_in_source` = `'form'` for every contact already opted in, `board_only` on the University board notes, and `read_at` on answered help messages), but the tables' `set_updated_at` triggers move the affected rows' `updated_at` to the migration time (`crm_contacts`, `crm_notes` and `field_help_messages`). |
| `2026-12-05-adjustments-removals.sql` | a database with `2026-12-04-final-polish.sql` (it refuses to run without it, and changes nothing) | Indicator adjustments and field removals (DECISIONS §160; its header lists every item): `metric_definitions.allows_removals` (default false) with the CHECK `metric_definitions_removals_only_when_added_up`; `field_reports_entry_type_check` gains `'adjustment'`; the function and trigger `field_metric_values_sign_rules` (a number below 0 only on an adjustment or on an indicator that allows removals; an adjustment holds one non-zero number on a Sum, non-percent indicator); nine views replaced with the same columns (`v_checkins`, `v_project_progress`, `v_public_metric_entries`, `v_public_results`, `v_project_results`, `v_pillar_metric_entries`, `v_pillar_results`, `v_business_figures`, `v_project_goal_progress`): adjustments add into sums but move no "As of" date, entry count, period window or "Last update", and no figure goes below 0. Dated 2026-12-05 so it sorts after the final polish. Apply it **before deploying** the version that adds adjustments: the app refuses to start without `allows_removals` and the trigger (`missingColumns()` and `missingTriggers()` in `server.js`). One transaction with a 2 s `lock_timeout`. With no adjustment and no minus number in the database every view returns the rows it did, so the previous app keeps working on it (tests/api/adjustments-migration.test.js). |
| `2026-12-06-goal-progress-needs-entry.sql` | a database with `2026-12-05-adjustments-removals.sql` (it refuses to run without it, and changes nothing) | Goal progress needs an entry (DECISIONS §161): `v_project_goal_progress` replaced with the same columns, so a goal that adds up reads 0 while the project has only adjustments for its indicator (as every other figure does), and counts the adjustments once an entry is approved. Apply it **before deploying** the version that has it (`services/progress.js` follows the same rule); the app does not refuse to start without it, and the previous app runs on it unchanged. With no adjustment in the database every row is what it was. One transaction with a 2 s `lock_timeout`. |
| `2026-12-07-project-indicator-website-choice.sql` | a database with both 2026-12-05 files (`2026-12-05-project-indicator-website.sql` and `2026-12-05-adjustments-removals.sql`; it refuses to run without either, and changes nothing) | An Off website choice outlives unticking the indicator (DECISIONS §164): the new table `project_indicator_website_off` (project, indicator; both cascade on delete) holds the choice for an indicator the project no longer ticks, so its past figures stay off the project's public page, updates, update emails and map card, and ticking it again brings it back Off. While the indicator is ticked `project_indicators.on_website` decides, as before. Created empty, so every public figure is what it was. Apply it **before deploying** the version that has it: that app reads the table on every public project page and refuses to start without it (`missingColumns()` in `server.js`). The previous app never names the table and runs on it unchanged (tests/api/website-choice-migration.test.js). One transaction with a 2 s `lock_timeout`. |

**Production record** (from `db-init --check` on 2026-12-04 11:05 UTC; dates are
`schema_migrations.applied_at`, UTC): `2026-12-01-after-4af5c83.sql` (2026-12-01),
`2026-12-01-individual-donor-label.sql` (2026-12-01), `2026-12-01-p9-view-grants.sql`
(2026-12-02), `2026-12-01-website-image-framing.sql` (2026-12-03),
`2026-12-02-admin-field-redesign.sql` (2026-12-03), `2026-12-03-users-last-seen-updated-at.sql`
(2026-12-03), `2026-12-04-final-polish.sql` (2026-12-03), `2026-12-05-adjustments-removals.sql`
(2026-12-04), `2026-12-05-project-indicator-website.sql` (2026-12-04),
`2026-12-06-goal-progress-needs-entry.sql` (2026-12-04) and
`2026-12-07-project-indicator-website-choice.sql` (2026-12-04): 11 files, 144 tables, views
and sequences. The last two were applied in that order from the VPC environment, after the
snapshot `srca-prod-before-overnight-20261204-0400`, each exiting 0 in about 1 s, with the
checksums `814ac414…` and `df420394…`. `2026-12-02-team-inbox.sql` is not recorded.

Each migration says in its header which commit it starts from. Apply them in name
order, each once, with one exception: `2026-12-02-team-inbox.sql` waits until Julian has
confirmed that the contact@solomonriseandcare.org mailbox exists, and
`2026-12-03-users-last-seen-updated-at.sql` does not wait for it. On production the
order is therefore the four 2026-12-01 files, `2026-12-02-admin-field-redesign.sql`,
`2026-12-03-users-last-seen-updated-at.sql` and `2026-12-04-final-polish.sql` (all of
them before deploying the redesign and the final polish), and
`2026-12-02-team-inbox.sql` whenever the mailbox is confirmed. The runner refuses a
second run of any file, and the three later files refuse to run before the redesign
file (`2026-12-04-final-polish.sql` also before the 2026-12-03 file). The final polish
does not need `2026-12-02-team-inbox.sql`: the app starts without it, and it still
applies cleanly after `2026-12-04-final-polish.sql` (`Checked: 143`, sha256
`3aeb325d…`). It still waits for the contact@ mailbox.

**The image framing file is exactly main's copy.** Its header comment still says
"DECISIONS §52", the number PR #8 gave its entry on main; that entry is §62 here (§52 is
phase 9's accessibility checks). The comment was left as it is on purpose: the file was
already on GitHub `main`, and teammates may have applied it locally with `npm run
db:migrate`, so changing a byte would give one file name two checksums (DECISIONS §63).
A migration file is never edited once it is on `main`; correct it in docs instead.

### When

Apply a migration **before** deploying the app version that needs it
([`README.md`](README.md) step (k)): the new code writes the new columns, and it checks
at start-up that they are there. One of the redesign's files is the exception:
`2026-12-02-team-inbox.sql` runs only once the mailbox is confirmed, even well after the
deploy. `2026-12-03-users-last-seen-updated-at.sql` is not an exception, although it adds
no column: the new app also checks its trigger and refuses to start without it, logging
`The database is missing the trigger users.users_set_updated_at of
2026-12-03-users-last-seen-updated-at.sql: a migration in db/migrations/ has not been
applied.` and exiting (`missingTriggers()` in `server.js`). So it goes right after the
redesign file, before the deploy (until DECISIONS §97 it could also go after).
`2026-12-04-final-polish.sql` is not an exception either: without it the final polish
exits at once, naming 27 columns (`projects.is_draft` … `public_documents.sort_order`)
and `the trigger field_reports.field_reports_self_approval_admin_only of
2026-12-04-final-polish.sql`. It goes right after the 2026-12-03 file, before the
deploy. The old app
keeps working on the migrated database, because the 2026-12-01 migration only adds
columns that have a default or may be empty and relaxes NOT NULL (the
backward-compatibility rule in [Writing the next migration](#writing-the-next-migration)).

**The redesign file (`2026-12-02-admin-field-redesign.sql`)** holds ACCESS EXCLUSIVE
locks on 22 relations until it commits: the 12 that already exist, all taken at the
start, and the 10 tables and views it creates (nobody else can be waiting for those).
It locks the view `v_public_metrics` first, which also locks the tables it reads
(`metric_definitions`, `metric_definition_versions`, `pillars`): a public page locks the
views it reads before their tables, so locking a table first could deadlock with a
visitor's request. Then `crm_contacts`, `crm_records`, `content_list_items`,
`project_tags`, `field_reports`, `media`, `projects` and `users`. Its own `lock_timeout`
is 2 s for each lock it waits for, so in the worst case requests that touch a table it
holds or waits for are held up for about 24 s (12 × 2 s) before it gives up and changes
nothing; once it has every lock, it finishes in about a second. On a production-shaped
copy with four visitors' request loops running it took 1.1 s, and no request failed
(the slowest waited 1.06 s). `canceling statement due to lock timeout` or a rare
`deadlock detected` both mean nothing was changed: run the same command again (below).
A local database brought up to
date with `npm run db:migrate` gets the same settings changes: example data is turned off
(set `show_example_data` to true on Data → Tables, or `npm run db:reset && npm run
seed:demo`, to see it again) and, with the team inbox file, notifications are addressed to
contact@ (locally they are only logged).

The 2026-12-01 file locks `applications`, `inquiries` and `metric_definitions`, in that order, before it
changes anything, and holds them until it commits; the whole run took 0.1 s on a copy
of the production build. While it waits for a table (at most 5 seconds per table,
`lock_timeout`), requests that touch that table, or one it already holds, wait too:
pages that show figures, the contact, Donate and application forms, and the CRM and
board screens. If a lock is not granted in time it gives up with `canceling statement
due to lock timeout` and changes nothing: run the same command again. A quiet time of
day keeps any wait short.

**The image framing file (`2026-12-01-website-image-framing.sql`)** is exactly main's
copy and sets no `lock_timeout` of its own. Its `ALTER TABLE`s need ACCESS EXCLUSIVE on
`content_versions` and `media`, which every picture and every website text reads.
`db-init --migrate` starts every migration's transaction with `set local lock_timeout =
'5s'`, before the file runs (`runMigrate` in `scripts/db-init.mjs`, DECISIONS §97). A
file's own `set local lock_timeout` comes later in the same transaction and wins, so the
redesign, 2026-12-03 and final-polish files keep their 2 s, and this file gets the 5 s: it waits at
most 5 s for `content_versions`, then at most 5 s for `media`. If either is not granted
in time, the run ends, about 5 s after its `Running …` line, with exit code 1 and
nothing changed (rehearsed on 2026-12-02 with another session holding a lock on `media`):

```
db-init failed: db/migrations/2026-12-01-website-image-framing.sql: canceling statement due to lock timeout
  Another session holds a lock on a table this file changes (pg_stat_activity: look for "idle in transaction"). Run it again when that session has ended.
  Nothing was changed in the database (it all runs in one transaction). Fix the cause and run it again.
```

The redesign, 2026-12-03 and final-polish files end the same way when one of their 2 s
waits runs out.

**`2026-12-03-users-last-seen-updated-at.sql`** replaces a trigger on `users`, with its
own `lock_timeout` of 2 s; once it has the lock it takes a moment.

**The final-polish file (`2026-12-04-final-polish.sql`)** runs in one transaction with
its own `lock_timeout` of 2 s per lock. It takes ACCESS EXCLUSIVE on the 12 views and 9
tables at the start (`crm_notes`, `crm_contacts`, `crm_records`, `inquiries`,
`email_log`, `field_help_messages`, `public_documents`, `field_reports`, `projects`;
locking a view also locks the tables it reads), then, part-way through, `users` and
`map_pins` (for the new foreign keys), `audit_log` (for the new index) and `settings`.
Once it has them all it finishes in about 0.1 s. While pages are being read
it can fail in two ways, and both change nothing:

- `canceling statement due to lock timeout` (about 2 s after `Running …`, with the
  "idle in transaction" hint above), when a request holds one of those tables, for
  example a write to `users.last_seen_at` or to `audit_log`;
- `deadlock detected`, when a public page reads the views in another order. In the
  rehearsal, with four visitors' request loops on the project pages, 9 of 9 attempts
  deadlocked, and each failed attempt gave up to three of those visitors an error page.
  With one request every 250 ms, or nobody on the site, it applied first time.

So run it only when nobody is using the site or the field app. Step 4 below checks that
first. After `deadlock detected`, run the same command again **at once** (up to five
times); if it still fails, check again that the site is quiet, wait for a quiet moment,
and try again. After `canceling statement due to lock timeout`, a session holds a lock
(often one *idle in transaction*, which retrying at once will not clear): find it and
end it or wait it out first ("Before each file, and if one hangs", below), then follow
the usual rule there: a minute between tries, at most three, at a quiet moment. The old
app keeps running on the three earlier files alone, and on all four.

#### Before each file, and if one hangs

A lock a migration waits for is usually held by a session that is *idle in
transaction*: a stuck request, or a `psql` someone left inside `BEGIN`. Look before each
file, from a second shell in the VPC environment (**Actions → Split into columns**), as
the master user. The password goes from its secret straight to `psql`, never on screen:

```bash
cd ~/srca-db-init && set -a && . ../db-init.env && set +a
srca_master() {
  PGPASSWORD="$(aws secretsmanager get-secret-value --secret-id "$SRCA_MASTER_SECRET_ID" \
    --query SecretString --output text | jq -r .password)" \
    psql "host=$DB_HOST dbname=srca user=srca_master sslmode=verify-full sslrootcert=$HOME/srca-db-init/certs/rds-global-bundle.pem" "$@"
}
srca_master -c "select pid, usename, application_name, state, wait_event_type,
    date_trunc('second', now() - xact_start) as in_transaction, left(query, 60) as query
  from pg_stat_activity
  where datname = 'srca' and pid <> pg_backend_pid()
    and (state like 'idle in transaction%' or wait_event_type = 'Lock' or application_name = 'srca-db-init')
  order by xact_start"
```

- **Before a file**, no row should be `idle in transaction` for more than a few
  seconds. One that is would block the migration: close that session (a forgotten
  `psql`), or end it with `srca_master -c "select pg_terminate_backend(<pid>)"`.
- **If a `--migrate` run hangs** (no new line for more than about 30 seconds: the
  redesign file alone may wait about 24 s for its locks before it gives up by itself),
  run the same query: the runner's session is `srca-db-init`, and
  `wait_event_type` `Lock` means it is waiting for a lock. **Ctrl-C does not release
  it**: the statement keeps waiting on the server after the runner has stopped, and
  every request queued behind it keeps waiting too. Cancel it from the second shell:

  ```bash
  srca_master -c "select pid, pg_cancel_backend(pid) from pg_stat_activity where application_name = 'srca-db-init'"
  ```

  The runner then stops with `canceling statement due to user request` and "Nothing was
  changed in the database". If the runner had already been stopped, use
  `pg_terminate_backend(pid)` in the same query. Then end or wait out the session that
  held the lock (`select pg_blocking_pids(<runner's pid>)` names it) and run the file
  again.
- **Running a file again is safe** after `canceling statement due to lock timeout`,
  `deadlock detected` or a cancel: each run is one transaction, which Postgres rolls
  back whole, and `schema_migrations` records the file only when it commits. Wait a
  minute between tries, at most three; if it still fails, stop and deploy nothing: the
  old version keeps running on the unchanged database. The final-polish file is the
  exception for `deadlock detected` only: run it again at once, up to five times
  ("When", above). After a lock timeout it follows this rule.

### Steps

1. **On the developer machine**, on the commit being released: `npm ci`, then
   `npm run bundle:db`. Keep the `sha256` line, and check that the `Migrations:` line
   names the file.
2. **Snapshot first** (regular CloudShell). A manual snapshot is the way back if the
   change itself turns out wrong after it is committed:

```bash
SNAP="srca-prod-before-migration-$(date -u +%Y%m%d-%H%M)"; echo "$SNAP" | tee ~/srca-snapshot-name
aws rds create-db-snapshot --region ap-southeast-2 --db-instance-identifier srca-prod-db \
  --db-snapshot-identifier "$SNAP" --query 'DBSnapshot.Status' --output text
aws rds wait db-snapshot-available --region ap-southeast-2 --db-snapshot-identifier "$SNAP" \
  && echo "snapshot $SNAP available"
```

   The name is also saved in `~/srca-snapshot-name` (the regular home is kept), for
   the database restore in [`README.md`](README.md) step (k). The `wait` must print
   `available` before any file is applied. Manual snapshots are kept (and billed for
   storage) until you delete them: keep this one until the new version has run well
   for a few days (step 8).
3. Do [steps 1 to 5](#step-1-regular-cloudshell-upload-the-bundle-and-check-the-app-secret)
   above with the new bundle: upload it, look up the IDs, create the endpoints stack,
   create the VPC environment, download and unpack. If the stack, the bucket or the VPC
   environment `srca-dbinit` is still there from an earlier run, steps 2 and 3 change
   nothing that exists (paste them anyway: they write the current endpoint into
   `db-init.env`), and in step 4 open the existing environment instead of creating
   one. After step 3, list the bucket (`aws s3 ls "s3://${BUCKET}/"`): it should hold
   `srca-db-init.zip` and `db-init.env` only. If `srca-content.zip` (SRCA's photos,
   [`README.md`](README.md) step (j2)) or `srca-restore.zip` / `restore.env` (step
   (n)) is still there, remove it now, for example
   `aws s3 rm "s3://${BUCKET}/srca-content.zip"`.

   `--check` in step 5 now reports the database as initialised and lists the
   migrations **already applied**, never the pending ones: compare its list with the
   migrations table above to see what is left. On production before the admin and field
   app redesign release it prints
   `Initialised: 119 tables, views and sequences in public` and
   `Migrations applied: 2026-12-01-after-4af5c83.sql (2026-12-01), 2026-12-01-individual-donor-label.sql (2026-12-01), 2026-12-01-p9-view-grants.sql (2026-12-01)`;
   after that release's files (image framing, redesign, last seen), `Initialised: 133 …`
   and those six files: the image framing file adds no relation (`Checked: 119 …` at the
   end of its run), the redesign file adds 14 (9 tables, the view
   `v_project_goal_progress` and 4 sequences: `Checked: 133 …`), and the 2026-12-03 file
   none (`Checked: 133 …`). A fresh build of this release's `db/schema.sql` has 132, all
   but `schema_migrations` (both checked on 2026-12-02 on a production stand-in). After
   the final polish's file as well, `Initialised: 143 …` and seven files, the last
   `2026-12-04-final-polish.sql`: it adds 10 (6 tables and 4 sequences: `Checked: 143
   …`), and a fresh build of the final polish's `db/schema.sql` has 142 (checked on
   2026-12-02 on the same stand-in). `2026-12-02-team-inbox.sql`, applied later, adds
   none. (A
   database built from 4af5c83 before its first migration printed `Initialised: 118 …`
   and `Migrations applied: none (no schema_migrations table yet)`.) Then come the `srca_app` sign-in check (`ok: signed in as srca_app
   ...`) and `Done in …`.
4. **VPC environment:** apply each file in the migrations table above that `--check`
   does not list yet, one command per file, in name order (except the team inbox file,
   below). On a database built from
   4af5c83 that is first:

```bash
node scripts/db-init.mjs --migrate db/migrations/2026-12-01-after-4af5c83.sql
```

   and then the next ones. On production, which has the first three since 2026-12-01
   (`2026-12-01-after-4af5c83.sql`, `2026-12-01-individual-donor-label.sql` and
   `2026-12-01-p9-view-grants.sql`), only:

```bash
node scripts/db-init.mjs --migrate db/migrations/2026-12-01-website-image-framing.sql
```

   and, for the admin and field app redesign, after every 2026-12-01 file and before
   deploying the redesign:

```bash
node scripts/db-init.mjs --migrate db/migrations/2026-12-02-admin-field-redesign.sql
```

   and right after it, also **before the deploy** (it needs the redesign's
   `users.last_seen_at`, and the new app refuses to start without its trigger):

```bash
node scripts/db-init.mjs --migrate db/migrations/2026-12-03-users-last-seen-updated-at.sql
```

   and, for the final polish, right after that, also **before the deploy** (it refuses
   to run without the redesign and 2026-12-03 files, and the new app refuses to start
   without its 27 columns and its trigger). First check that no other request is running
   (it locks the public views and nine tables at once, and gives up on a deadlock while
   pages are being read: "When", above). This uses `srca_ro`, the function in the
   pre-flight block below (paste that block first if this tab has not run it); expect
   `0`, and if not, wait a minute and ask again:

```bash
srca_ro -c "select count(*) as other_app_sessions_busy from pg_stat_activity
  where usename = 'srca_app' and pid <> pg_backend_pid() and state <> 'idle'"
node scripts/db-init.mjs --migrate db/migrations/2026-12-04-final-polish.sql
```

   Its `File:` line must end `sha256
   8de8b46f8b2cb4dee477dd44e473b449554bdcf608da2710c9654770ff582ece` (stop if not:
   wrong bundle). `Applied before:` lists the six earlier files. Between `Running …` and
   `Recorded …` it prints one expected notice, from its `drop trigger if exists`:

```
  Running db/migrations/2026-12-04-final-polish.sql as srca_owner
    NOTICE: trigger "field_reports_self_approval_admin_only" for relation "field_reports" does not exist, skipping
  Recorded 2026-12-04-final-polish.sql in schema_migrations
  Checked: 143 tables, views and sequences, all owned by srca_owner
  Committing
Done in 0.1 s. 2026-12-04-final-polish.sql is applied and recorded; a second run will refuse.
```

   Exit code 0. On `deadlock detected` (nothing changed), run it again at once, up to
   five times. On `canceling statement due to lock timeout` (nothing changed), first find
   the session holding the lock, then wait a minute between tries ("When" and "Before
   each file, and if one hangs", above). Then
   `node scripts/db-init.mjs --check` must print `Initialised: 143 tables, views and
   sequences in public` and seven migrations, ending with
   `2026-12-04-final-polish.sql (…)`. **Do not deploy the final polish while
   `2026-12-03-users-last-seen-updated-at.sql` or `2026-12-04-final-polish.sql` is
   missing from that list**: the new version would not start.

   Then, **only once Julian has confirmed that the mailbox contact@solomonriseandcare.org
   exists** (it can be later, with the new app already running; the final polish does
   not need it at boot):

```bash
node scripts/db-init.mjs --migrate db/migrations/2026-12-02-team-inbox.sql
```

   Before each file, check that no session is idle in transaction (["Before each file,
   and if one hangs"](#before-each-file-and-if-one-hangs) above).

   Before the redesign file, record these numbers so the hand-over can say what
   changed: sent-back entries without a reason (expected 0), stories and map pins
   waiting for approval (they become drafts once the approval queue is gone), CRM emails
   longer than 254 characters and phones with no digit (not copied to the new lists),
   the values of `staff_time_zone`, `require_publish_approval` and `notification_email`
   (the migration changes `staff_time_zone` while it is `America/Denver`, and sets
   `require_publish_approval`, `show_example_data` and `business_days` whatever their
   value: if approval was on, tell the editors that waiting items become drafts), the
   number of active check-in rules and of numbers in approved real entries (the sources
   of the indicators; on production the loader's baseline entries alone give 6) and the
   partners About should show after the first boot. `--check` does not print them. Read them in
   the VPC tab as `srca_app` in a read-only transaction (the password goes from its
   secret straight to `psql`, never on screen), and copy the output into the deploy
   notes (the VPC tab cannot download files):

```bash
cd ~/srca-db-init
srca_ro() {
  PGPASSWORD="$(aws secretsmanager get-secret-value --secret-id srca/prod/db-app \
    --query SecretString --output text | jq -r .password)" \
  PGOPTIONS='-c default_transaction_read_only=on' \
    psql "host=$DB_HOST dbname=srca user=srca_app sslmode=verify-full sslrootcert=$HOME/srca-db-init/certs/rds-global-bundle.pem" "$@"
}
srca_ro -c "select key, value from settings where key in ('staff_time_zone', 'require_publish_approval',
    'notification_email', 'show_example_data', 'business_days', 'require_mfa_for_field', 'online_giving_link')
  order by key" \
  -c "select 'sent back without a reason (expect 0)' as item, count(*) as n from field_reports
      where status = 'needs_changes' and coalesce(review_comment, '') !~ '[^[:space:]]'
    union all select 'stories waiting for approval (become drafts)', count(*) from stories
      where status = 'in_review' or approval_requested_at is not null
    union all select 'map pins waiting for approval (become drafts)', count(*) from map_pins
      where deleted_at is null and (status = 'in_review' or approval_requested_at is not null)
    union all select 'CRM emails over 254 characters (not copied)', count(*) from crm_contacts
      where char_length(email) > 254
    union all select 'CRM phones with no digit or over 40 characters (not copied)', count(*) from crm_contacts
      where phone is not null and (phone !~ '[0-9]' or char_length(btrim(phone)) > 40)
    union all select 'active check-in rules', count(*) from project_checkin_rules where is_active
    union all select 'project numbers in approved real entries (optional indicators)', count(*) from
      (select distinct fr.project_id, fmv.metric_definition_id from field_metric_values fmv
         join field_reports fr on fr.id = fmv.report_id where fr.status = 'approved' and not fr.is_example) n
    union all select 'partners expected on About after the first boot', count(*) from crm_records
      where show_as_partner and public_name is not null and not is_example"
```

   Before the final-polish file, record who and what it affects (same tab, read-only),
   and copy the output into the deploy notes. **No-go for the final-polish file until
   Julian has decided for each editor and each open `editor` invite.**

   - The first query lists every active editor and viewer, the second the open invites.
     From the deploy an editor is a "Website editor" (Website and Settings only), and an
     open invite listed with `editor` gives Website editor when accepted. Julian decides
     for each whether they stay so or become an admin after the deploy (`README.md` (k),
     the redesign release, item 2).
   - The third counts the opted-in contacts the file will label "ticked the box"
     (`'form'`), and those of them with no opted-in inquiry, which staff set by hand: if
     there are any, ask Julian whether to relabel them afterwards.
   - The fourth counts the two example accounts of `seed-demo.sql`'s phase 2 (expect 2).
     Phase 10 after the deploy (step 7) needs `field.demo@example.org` and changes
     nothing without it: if the count is lower, the example projects wait.
   - The fifth shows the switches. Keep `auto_reply_enabled` for the comparison after
     the deploy and for a rollback (`../docs/RUNBOOK.md`, "Deploy and roll back"). Send
     news, Send project updates and AI drafting have no row before the file (no row is
     off), and `show_example_projects` does not exist yet (the file adds it as false).
   - The sixth says whether the blocks that get new default text were ever edited:
     `takes_new_default` `t` means never edited, so the new text arrives at the first
     boot; `f` keeps production's text (DECISIONS §92). **If `privacy.body` shows `f`,
     the new Privacy text (it names Anthropic) must be put in by hand before
     `ANTHROPIC_API_KEY`** (`README.md` (k), the redesign release, item 11). For an
     edited `global.brand.accent`, `emails.crm_reply.body` or founder block, tell Julian
     which; a published coral accent falls back to Forest Green anyway.

```bash
srca_ro -c "select u.id, u.email, string_agg(r.key, ', ' order by r.key) as roles
    from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
   where u.status = 'active' and u.id in (select ur2.user_id from user_roles ur2 join roles r2 on r2.id = ur2.role_id
                                            where r2.key in ('editor', 'viewer'))
   group by u.id, u.email order by u.id" \
  -c "select i.email, string_agg(r.key, ', ') as roles, i.expires_at from invites i
        join invite_roles ir on ir.invite_id = i.id join roles r on r.id = ir.role_id
       where i.accepted_at is null and i.expires_at > now() group by i.id, i.email, i.expires_at" \
  -c "select count(*) filter (where c.newsletter_opt_in) as opted_in,
             count(*) filter (where c.newsletter_opt_in and not exists (select 1 from inquiries i
                               where i.contact_id = c.id and i.newsletter_opt_in)) as opted_in_by_staff
        from crm_contacts c" \
  -c "select count(*) as phase_2_example_accounts from users
       where email in ('field.demo@example.org', 'editor.demo@example.org')" \
  -c "select key, value from settings
       where key in ('auto_reply_enabled', 'news_sending_enabled', 'project_updates_enabled', 'ai_features_enabled',
                     'show_example_projects', 'notification_email')
       order by key" \
  -c "select b.key, count(v.id) as versions,
             bool_and(v.created_by is null and v.change_note = 'Starting text'
                      and b.draft_version_id is not distinct from b.published_version_id) as takes_new_default
        from content_blocks b join content_versions v on v.block_id = b.id
       where b.key in ('privacy.body', 'global.brand.accent', 'emails.crm_reply.body') or b.key like 'about.founders.%'
       group by b.key order by b.key"
```

   The CRM addresses counted as not copied are left out of the new email and phone
   lists; this output is the record of how many there were. The redesign file's own run
   prints the same count when there are any. `db-init --migrate` prints every NOTICE and
   WARNING a file raises, and Postgres's own notices, as it gets them: indented under the
   file's `Running …` line, before `Recorded …`, as `NOTICE: <message>` (or `WARNING:
   …`), with the detail in brackets when there is one. On a copy of production with one
   phone that has no digit, the redesign file printed (the first notice comes from its
   `drop trigger if exists` and appears on every first run: expected):

```
  Running db/migrations/2026-12-02-admin-field-redesign.sql as srca_owner
    NOTICE: trigger "projects_public_point" for relation "projects" does not exist, skipping
    NOTICE: 0 contact emails and 1 phones were not copied to the new lists (too long / no digits)
  Recorded 2026-12-02-admin-field-redesign.sql in schema_migrations
  Checked: 133 tables, views and sequences, all owned by srca_owner
```

   Notices never stop a run; copy them into the deploy notes with the numbers above.
   The image framing and 2026-12-03 files print none on production; the final-polish
   file prints the one shown with its command above.

   After the deploy, the same `srca_ro` runs the partners check from the redesign
   migration's header (if the tab timed out: first
   [Step 5](#step-5-vpc-environment-download-unpack-and-check) at the top of this file,
   which downloads, unpacks and sources `db-init.env`, then the `srca_ro` block above).
   The two numbers must be equal:

```bash
srca_ro -c "select (select count(*) from content_list_items i join content_lists l on l.id = i.list_id
                     where l.key = 'about.partners.items') as partners_on_about,
                   (select count(*) from crm_records
                     where show_as_partner and public_name is not null and not is_example) as partners_in_crm"
```

   Then check every real project's indicators and Required switches (they are there as
   soon as the redesign file is applied, so this can also run before the deploy):

```bash
srca_ro -c "select p.name as project, coalesce(string_agg(md.key || case when pi.required then ' (required)' else '' end,
                   ', ' order by pi.sort_order), '(none)') as indicators
  from projects p left join project_indicators pi on pi.project_id = p.id
  left join metric_definitions md on md.id = pi.metric_definition_id
 where not p.is_example group by p.id, p.name order by p.id"
```

   The migration took them from the active check-in rules (Required unless the number
   adds up) and then, optional and last, from the numbers already in approved real
   entries. On a stand-in built as production was (4af5c83, the three 2026-12-01 files,
   both content loaders of 5bd0a58) every real project got at least one, 16 in all, 7
   Required. Production should print the same (the names in brackets are what the admin
   shows on Projects → the project → Progress and indicators):

   | Project | `indicators` |
   |---|---|
   | School fees, nursery to Form 7 | `attendance (required), people_served` (Attendance, People served) |
   | Wash stations at family homes | `people_served, wash_stations_built` (People served, Wash stations built) |
   | Safe home repairs | `people_served` |
   | Food support for widows and single mothers | `people_served` |
   | Local building crews | `employees` (Local employees) |
   | Microloans for new businesses | `microloans_provided` (Microloans provided) |
   | Café and shave ice pilot | `employees (required), hours_worked, monthly_revenue (required), self_sustaining_progress (required)` (Local employees, Hours worked, Monthly revenue, Progress toward self-sustaining) |
   | Farming and gardens pilot | the same four as the café pilot |

   From the rules: school fees' `attendance`, the `people_served` of wash stations and
   safe home repairs, and the two pilots' four business numbers. From the loader's
   approved baseline entries: school fees' `people_served`, `wash_stations_built`, food
   support's `people_served`, `employees` for the building crews and
   `microloans_provided`.

   A number staff recorded in another approved real entry since 2026-12-01 adds one more
   optional indicator at the end of that project's list. A real project with `(none)`,
   or one that lacks a number above, means the migration did not run as expected: stop
   and compare with the pre-flight numbers. Whether each indicator stays and which are
   Required is then the team's choice (Projects → the project → Progress and
   indicators).

   The example output below is for the first file; each later one prints the same
   shape with the files before it on the `Applied before:` line (for
   `2026-12-01-website-image-framing.sql`: `Applied before: 2026-12-01-after-4af5c83.sql,
   2026-12-01-individual-donor-label.sql, 2026-12-01-p9-view-grants.sql`).

   Success looks like this:

```
SRCA database initialiser
  Target: database srca on srca-prod-db.xxxxxxxxxxxx.ap-southeast-2.rds.amazonaws.com:5432, TLS verified with certs/rds-global-bundle.pem
  Mode:   apply the migration 2026-12-01-after-4af5c83.sql once
  Reading the master user's secret from Secrets Manager (arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:rds!db-…)
    through https://vpce-0abc…-xyz.secretsmanager.ap-southeast-2.vpce.amazonaws.com
  Connected as srca_master to PostgreSQL 17.x over TLSv1.3
  File:   db/migrations/2026-12-01-after-4af5c83.sql, sha256 <64 hex digits>
  No migrations applied before this one
  Running db/migrations/2026-12-01-after-4af5c83.sql as srca_owner
  Recorded 2026-12-01-after-4af5c83.sql in schema_migrations
  Checked: 119 tables, views and sequences, all owned by srca_owner
  Committing
Done in 0.4 s. 2026-12-01-after-4af5c83.sql is applied and recorded; a second run will refuse.
```

   The count is one more than before (`schema_migrations`). The exit code is 0.
5. **Check:** `node scripts/db-init.mjs --check` now prints the line
   `Migrations applied: 2026-12-01-after-4af5c83.sql (<UTC day it was applied>)`,
   followed by the `srca_app` sign-in check and `Done in …`:

```
SRCA database initialiser
  Target: database srca on srca-prod-db.xxxxxxxxxxxx.ap-southeast-2.rds.amazonaws.com:5432, TLS verified with certs/rds-global-bundle.pem
  Mode:   check only (changes nothing)
  Reading the master user's secret from Secrets Manager (arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:rds!db-…)
    through https://vpce-0abc…-xyz.secretsmanager.ap-southeast-2.vpce.amazonaws.com
  Connected as srca_master to PostgreSQL 17.x over TLSv1.3
  Roles: srca_owner exists, srca_app exists, srca_readonly exists
  srca_master can SET ROLE srca_owner
  Initialised: 119 tables, views and sequences in public
  Migrations applied: 2026-12-01-after-4af5c83.sql (2026-12-01)
  Reading srca_app's secret from Secrets Manager (srca/prod/db-app)
  Checking that srca_app can sign in with the password from its secret
    ok: signed in as srca_app over TLSv1.3, read 4 rows from roles, no CREATE right
Done in 1.4 s.
```

   Running the same `--migrate` command again prints `Refused:
   2026-12-01-after-4af5c83.sql was already applied ...` with exit code 2 and changes
   nothing.
6. Keep the endpoints, the bucket and the VPC environment until the deploy in step 7 is
   done: the partners check after the deploy (step 4) and, for the final polish, its
   example projects (step 7) run from the VPC tab. Then
   [Step 7](#step-7-clean-up): clean up the endpoints, the bucket and the VPC
   environment (for the admin and field app redesign: [`README.md`](README.md) step (k),
   the redesign release, item 6; keep them if the team inbox file follows the same day).
7. Deploy the app version that needs it ([`README.md`](README.md) step (k)); its
   deploy block runs the smoke test. After it, and after the partners check in step 4,
   clean up as step 6 says.

   **Do not run the content loaders again.** `load-client-content.mjs` and
   `load-srca-projects.mjs --apply` ([`README.md`](README.md) step (j2)) were the first
   content load after the 2026-12-01 migration, and on production they already ran on
   2026-12-01. They are not part of this or any later release's deploy.

   **The final polish's example projects, after its deploy.** From the VPC tab (if it
   timed out, first [Step 5](#step-5-vpc-environment-download-unpack-and-check) and the
   `srca_ro` block of step 4), with the same bundle, add phase 10 of `db/seed-demo.sql`
   only: ten example projects with their entries, pictures and map pins. **Never run the
   whole seed on production** (`--seed-demo-only` without `--phase`, or `--seed-demo`):
   its phase 9 would publish example text on SRCA's own indicators. The runner refuses
   both, and every phase but 10, on a database with real projects (exit code 2, nothing
   changed), but do not rely on that. Count before and after:

```bash
cat > ~/phase10-check.sql <<'SQL'
select count(*) filter (where is_example) as example_projects, count(*) filter (where not is_example) as real_projects,
       count(*) filter (where is_example and is_published) as example_published from projects;
select count(*) as example_entries, count(*) filter (where status = 'approved') as approved,
       count(*) filter (where status = 'pending_review') as waiting from field_reports where id::text like 'ea000000-%';
select count(*) filter (where is_example) as example_map_pins from map_pins;
select key, value from settings where key in ('show_example_projects', 'show_example_data') order by key;
SQL
srca_ro -f ~/phase10-check.sql
node scripts/db-init.mjs --seed-demo-only --phase 10
srca_ro -f ~/phase10-check.sql
```

   Phase 10 prints the usual header with `Mode:   add phase 10 of seed-demo.sql to an
   initialised database`, then `Running db/seed-demo.sql (phase 10) as srca_owner`,
   `Committing` and `Done in …`, exit code 0. It prints no count of what it added and
   **records nothing** (not in `schema_migrations`, not in the audit log), so the two
   counts are the only record: copy both into the deploy notes. After it,
   `example_projects` is 10 more than before (all published), `real_projects` is
   unchanged, there are 69 example entries (66 approved, 3 waiting) and 10 more example
   map pins, and `show_example_projects` is still false, so none of it is public until
   an admin turns on **Show example projects on the website** (Website → Projects →
   Example projects). A second run adds nothing. It needs phase 2's example account
   `field.demo@example.org`; without it the run ends "… Nothing was changed." Examples
   can be removed later in the admin (Delete, then Delete for good in Recently deleted).
   The relation count stays 143.

   Every boot logs one warning, `CMS blocks in the database that no page declares any
   more`, with a count: about 131 for the 2026-12-01 releases, about 172 since the
   admin and field app redesign, and about 41 since the final polish (about 162 for an
   older version rolled back onto a database the redesign has used; 5bd0a58 logs about
   172 on a database the final polish has used). Those are website blocks an earlier version created
   when it started that the running version no longer uses: the text of the pages the
   2026-12-01 release removed (the three Donate paths, Nonprofits, the Project board),
   their menu and footer links and their cards on Donate and Get involved, a few Home
   and Our impact blocks, and the blocks the redesign replaced. This is expected and
   harmless: no page shows them, and they are kept on purpose so their version history
   survives. A database built fresh from the running version never has them.
8. **A few days later**, once the new version has run well: delete the snapshot from
   step 2, in regular CloudShell. `$SNAP` is gone by then, so the first command lists
   the manual snapshots; set `SNAP` to the name step 2 printed (also in
   `~/srca-snapshot-name`).

```bash
aws rds describe-db-snapshots --region ap-southeast-2 --db-instance-identifier srca-prod-db \
  --snapshot-type manual --query 'DBSnapshots[].[DBSnapshotIdentifier,SnapshotCreateTime]' --output text
SNAP=srca-prod-before-migration-YYYYMMDD-HHMM   # the name step 2 printed
aws rds delete-db-snapshot --region ap-southeast-2 --db-snapshot-identifier "$SNAP" \
  --query 'DBSnapshot.Status' --output text
```

**If it fails:** a line starting `db-init failed:` that ends "Nothing was changed in the
database" means exactly that. `canceling statement due to lock timeout` means a request
held one of the file's tables for longer than the migration waits for each: nothing was
changed, so run the same command again ([Before each file, and if one
hangs](#before-each-file-and-if-one-hangs); at a quieter time if it repeats).
A message naming applications that break a new rule (for example "applications 12 are
applications without team size, amount or dates") means a row has to be corrected
first; the migration changes nothing until it is.

### Writing the next migration

- Name it `YYYY-MM-DD-what-it-does.sql` in `db/migrations/`, wrap it in `begin;` /
  `set local role srca_owner;` ... `commit;` like `db/schema.sql`, and make every step
  check first (`add column if not exists`, constraints added in a `do` block only when
  missing), so it also survives being run by hand twice.
- Change `db/schema.sql` (and `db/seed.sql`) the same way, so a fresh build and a
  migrated database end up identical. Prove it as the 2026-12-01 one was: build a
  database from the previous commit's files, apply the migration with `--migrate`,
  and compare `pg_dump --schema-only` with a database built from the new files.
- Never edit a migration that has been applied anywhere: `--migrate` refuses its name
  either way, and says when the contents differ. Write a new one.
- A new NOT NULL column needs a default (or a backfill before the constraint), and a
  new CHECK must hold for every existing row: test it first and raise a plain message.
  Settings and content belong to the admins once seeded; a migration adds missing
  reference rows (`on conflict do nothing`) and changes a seeded one only while it
  still holds the seed's value (as `2026-12-01-individual-donor-label.sql` does), so an
  admin's own edit is never overwritten.
- Keep it backward compatible with the version currently deployed. Only add tables,
  columns (nullable or with a default), indexes and constraints the current code
  already satisfies, or relax constraints. Drop, rename or tighten only in a later
  release, once no deployed version uses the old shape. If a migration cannot follow
  this, its header must say so, and a rollback in [`README.md`](README.md) step (k)
  then needs the pre-migration snapshot.
- Lock the tables it changes at the start (`lock table ... in access exclusive mode`,
  the least-read first) under a short `set local lock_timeout`, as the 2026-12-01 one
  does, so a busy table makes it give up quickly instead of holding the others.
  Locking views first does not rule out a deadlock with page reads: the final-polish
  file, which does it, still deadlocked under steady page loads. Rehearse a new file
  against the live version with a few visitors' request loops running.

## Fallback: no Secrets Manager endpoint

Use this only if the interface endpoint cannot be created (for example, a permissions
boundary forbids it). The S3 gateway endpoint is still needed for the zip, and it has no
charge.

1. In step 3, add `CreateSecretsManagerEndpoint=false` to `--parameter-overrides`.
   `SM_ENDPOINT` is then empty, so `db-init.env` gets no
   `AWS_ENDPOINT_URL_SECRETS_MANAGER` line.
2. In step 5, after `set -a; . ../db-init.env; set +a`, run
   `unset SRCA_MASTER_SECRET_ID SRCA_APP_SECRET_ID`.
3. Run `db-init` as in step 6. It asks for the master user name (shown), the master
   password (not shown) and `srca_app`'s password twice (not shown).
4. Get each value from the Secrets Manager console: open the secret (the RDS one is
   named `rds!db-…`; the app one is `srca/prod/db-app`), choose **Retrieve secret value**,
   copy one value, and paste it at the prompt.

The trade-off: the passwords are shown in the console and pass through your clipboard.
Close the secret's page as soon as you have pasted, copy something harmless to clear the
clipboard, and do not do this on a shared screen.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `aws s3 cp` in the VPC environment hangs or says `Could not connect to the endpoint URL` | The endpoints stack is not complete, or the VPC environment is not in `srca-prod-private-1`. Check the stack status (step 3) and the environment's subnet (**Actions > View details**). |
| `aws s3 cp` says `AccessDenied` or `403` | The bucket name differs from the stack's `BundleBucket` (the endpoint policy allows only that bucket), or the object is missing. Repeat the copies in step 3. |
| `Could not read the master user's secret ... timed out` or `Could not connect to the endpoint URL` | The Secrets Manager endpoint is missing or still being created, `AWS_ENDPOINT_URL_SECRETS_MANAGER` is not set (did you run the `set -a` line?), or the environment does not use `srca-prod-cloudshell-sg`. |
| `AccessDeniedException` reading a secret | Your role lacks `secretsmanager:GetSecretValue`, or the secret uses a customer-managed KMS key your role cannot use. The RDS-managed secret uses `aws/secretsmanager` by default. |
| `Could not read ... ResourceNotFoundException` | Wrong secret id. Check `db-init.env` against step 2. |
| `The host name does not resolve` | `DB_HOST` is wrong, or this is the regular environment, not the VPC one. |
| `No connection` or a connect timeout | The VPC environment must use `srca-prod-vpc`, a private subnet and `srca-prod-cloudshell-sg`. `srca-prod-db-sg` must allow 5432 from that group. The instance must be **Available**. |
| `TLS verification failed` | `DB_HOST` must be the endpoint name, not an IP address. If AWS has issued new CAs, update `certs/rds-global-bundle.pem` and rebuild the bundle. |
| `Wrong password for ...` | For the master user, the secret may have rotated during the run: run it again. For `srca_app`, the secret's password differs from what was set: run `--sync-app-password`. |
| `permission denied to alter role` when setting `srca_app`'s password | The instance's parameter group has `rds.restrict_password_commands` on, and the master user is not in `rds_password`. Turn the parameter off or grant the role. Nothing was changed. |
| `PostgreSQL 16 or later is required` | The instance runs an older engine version. §17.4 requires PostgreSQL 17. |
| `The app secret's username is "...", but it must be "srca_app"` | Fix `srca/prod/db-app` so `username` is `srca_app`. |
| Creating the VPC environment fails | Your role needs the EC2 network-interface permissions listed in [Required IAM permissions](https://docs.aws.amazon.com/cloudshell/latest/userguide/aws-cloudshell-vpc-permissions-1.html), and you may already have two VPC environments. Delete an old one. |

For a read-only look at the database, `psql` is preinstalled in CloudShell:
`psql "host=$DB_HOST dbname=srca user=<master user> sslmode=verify-full sslrootcert=certs/rds-global-bundle.pem"`.
It prompts for the password without showing it, so it needs the fallback's copy and paste.

## How this was tested

Locally, against PostgreSQL 17 in Docker, with the zip unpacked outside the repository
and `db-init` connecting as a **non-superuser** master role (`LOGIN CREATEROLE
CREATEDB`, owner of the target database, with `ADMIN` but not `SET` on the srca roles,
which is what Postgres 16+ gives the creator of a role on RDS). The secrets came from a
stand-in `aws` command that answers `get-secret-value`, so the Secrets Manager code path
ran. Checked:

- `--check`, a full run, `--seed-demo`, `--seed-demo-only` (twice: the second adds no
  rows), and `--sync-app-password` with all three values typed at the prompts in a real
  terminal (the transcript contains neither password).
- A second run refuses with exit code 2 and changes nothing.
- A failure in the last statement of `seed.sql` leaves no tables, no extensions, the
  database owner and ACL unchanged, and the master's role memberships unchanged.
- The schema dump (owners and grants included) and every table's row count are
  identical to a database built by `npm run db:reset` and `npm run seed:demo`.
- The app (`src/db.js`, `createApp`, the CMS registry sync) runs against the result as
  `srca_app`: the home page and public APIs answer 200, and `srca_app` cannot create a
  table.
- TLS, through a local TLS front with test certificates: it connects when the server
  certificate chains to the CA file in `certs/` and names the host; it refuses an
  IP address that is not in the certificate, a certificate not signed by the RDS CAs,
  and a server without TLS.
- No password appears in any output, including error messages for malformed secrets.

`--migrate` and `2026-12-01-after-4af5c83.sql` (2026-12-01), on the same PostgreSQL 17
with the same kind of non-superuser master:

- A stand-in for production: an empty database owned by the master, `db-init
  --seed-demo` from commit `4af5c83`'s own files, that commit's app started once (CMS
  registry sync, jobs, its smoke test), then through that commit's services an admin
  from create-admin's invite with MFA, a field user invited by the admin, the one
  setting the team changed (`require_mfa_for_field` off; `show_example_data` left on,
  as in production), a contact-form inquiry, an open problem and an application, then
  more staff-entered rows (applications in every status, milestones, a progress
  report, reviews and scores, real metrics, inquiries of every type).
- `--check` before and after, with the passwords read through a stand-in `aws` CLI,
  printed the `Migrations applied:` line, then the `srca_app` sign-in check and `Done
  in`. `--migrate` applied it in 0.1 s; its rows were unchanged (every table compared
  row by row with a copy taken just before, timestamps included); the existing
  applications got `kind = 'application'`, the metrics `public_order = 0`. The second
  `--migrate` refused with exit code 2. The same from the unpacked bundle, on another
  copy.
- Locks, on another copy: a transaction holding a read lock on one of the three
  tables for 20 seconds made `--migrate` give up after 5 seconds with `canceling
  statement due to lock timeout`, leaving no column and no `schema_migrations`.
  Meanwhile reads of the tables it had not reached yet answered at once, and reads of
  the table it waited for and of those it held waited about 4 seconds. Run again after
  the transaction ended, it succeeded.
- The `4af5c83` app on a migrated copy (a rollback): its smoke test passed, its pages
  answered 200 with no errors in the log, and its services still wrote an inquiry and
  an application (which got `kind = 'application'`).
- `--seed-demo-only` from the new bundle on a migrated copy added exactly the new
  example rows (2 open problems, 5 rubric criteria, 1 contact, 2 applications, 2
  milestones, 1 progress report); run again, it added nothing.
- The current app then started on it (registry sync added the new blocks; the only
  warning was the expected one about 132 undeclared blocks, step 7 above), wrote each
  new column through its own services (a Donate inquiry with "Ways to give", an
  unfunded problem and a submission with a link), both content loaders ran with
  `--apply` (`show_example_data` went from true to false), and `npm run smoke` passed
  all 11 checks. No rendered page links to a removed route.
- `pg_dump --schema-only` of the result equals that of a database built from the new
  `db/schema.sql` (built with `db-init --seed-demo` by the same master), except for
  two things: `schema_migrations` itself, and the order of the four new columns, which
  `ALTER TABLE` puts last (so `pg_dump` also lists their two column grants later).
  With each table's lines sorted, the dumps are identical.
- The file run a second time by hand (psql), and run on a database built from the new
  `db/schema.sql`, changes nothing. A row that breaks a new CHECK stops it with a
  message naming the row, and a failing migration leaves no trace (no column, no
  table, no `schema_migrations` row).

`2026-12-01-p9-view-grants.sql` (2026-12-01), on the same PostgreSQL 17 with the same
kind of non-superuser master:

- A stand-in for production: `db-init --seed-demo` from commit `4af5c83`'s own files,
  then `2026-12-01-after-4af5c83.sql` and `2026-12-01-individual-donor-label.sql` with
  `--migrate` from the phase 9 files. Before this migration `srca_app` held `INSERT,
  UPDATE, DELETE` on `v_pillar_metric_entries` and `v_pillar_results` and only `SELECT`
  on the other nine views (a write to either view was still refused: "Views containing
  WITH are not automatically updatable").
- `--migrate` applied it in 0.0 s. Afterwards `srca_app` had none of the three on any
  of the 11 views and still had `SELECT` on all of them, as did `srca_readonly`.
  Comparing every table's, view's, sequence's and column's ACL, the default
  privileges and the database ACL before and after, the only change was those two
  views' `srca_app` entry (`arwd` to `r`). Every table's rows were unchanged (`pg_dump
  --data-only` identical). The second `--migrate` refused with exit code 2; the file
  run again by hand (psql) changed nothing.
- `pg_dump --schema-only` of the result equals that of a database built from phase 9's
  `db/schema.sql` except for `schema_migrations` and the four columns the first
  migration adds last; with each entry's lines sorted, the dumps are identical. On that
  fresh build the migration changed no ACL.
- Its final check fails, and nothing is kept, if `srca_app` can still write to a view
  by another route (tried with `INSERT` on a view granted to `PUBLIC`); a column-level
  `INSERT` or `UPDATE` grant on a view is removed by the revoke. On a database without
  the SRCA tables it refuses before changing anything.
- Locks: while another transaction held a change to `v_pillar_results`' definition, it
  gave up after 5 seconds with `canceling statement due to lock timeout`, recording
  nothing. While its own transaction was held open after the revokes, `srca_app` read
  the views at once (a few milliseconds).
- Every `npm test` repeats the main check (`tests/api/db-migrate.test.js`): it gives
  `srca_app` the view grants a `4af5c83` build had, applies the file with `--migrate`,
  and checks that the first query of `../docs/DB_ROLES.md`, "Checking a live
  database", returns no rows and that the grants equal a fresh build's.

`2026-12-01-website-image-framing.sql` (2026-12-01, checked when PR #8 was merged into
the unified tree, DECISIONS §63), on the same PostgreSQL 17 with the superuser standing
in for the master:

- A stand-in for production: `db-init --seed-demo` from phase 9's own files (commit
  `5bd0a58`, whose `db/schema.sql` has the three applied migrations folded in), then
  those three with `--migrate` from the same files, so `--check` listed them as
  production does. `--migrate` with this file printed `Applied before:
  2026-12-01-after-4af5c83.sql, 2026-12-01-individual-donor-label.sql,
  2026-12-01-p9-view-grants.sql` and recorded it; the second `--migrate` refused with
  exit code 2.
- `pg_dump --schema-only --no-owner` of the result equals that of a fresh build of the
  merged `db/schema.sql` except for `schema_migrations` and the order of the four new
  columns, which `ALTER TABLE` adds last; with each entry's lines sorted, the dumps are
  identical. Every column, constraint, table and column grant of `srca_app` and
  `srca_readonly`, every ACL, every view definition and the default privileges are the
  same. The merged schema changes no view (none exposes `focal_x` or `focal_y`), so no
  view is recreated and phase 9's view grants are untouched.
- The file run again by hand (psql) on the migrated copy, and on a fresh build of the
  merged schema, changed nothing.

`2026-12-02-admin-field-redesign.sql` and `2026-12-02-team-inbox.sql` (2026-12-02, the
admin and field app redesign), on the same PostgreSQL 17 (srca-pg) with the superuser
standing in for the master, throwaway databases only:

- A stand-in for production: a database built from commit `be23010`'s `db/` (its
  `schema.sql` has the four 2026-12-01 files folded in) with `seed.sql` and
  `seed-demo.sql`, then both files applied twice each, as psql would run them. First
  runs: 25 ms and 1 ms; second runs changed nothing ("already exists, skipping" notices
  only).
- The catalog of that migrated database (columns, constraints, column and relation
  grants, indexes, triggers, view definitions, function sources and grants: the same
  query `tests/api/db-migrate.test.js` now uses) equals a fresh build of this commit's
  `db/schema.sql`, 8683 entries each, and applying both files to the fresh build changes
  none of it.
- Every `npm test` repeats it: `tests/api/redesign-migration.test.js` puts an example
  build back into the state before the file (new lists emptied, the old CHECKs back,
  sent-back entries without a reason, the old settings, awkward CRM rows), runs it,
  compares the indicators with ones worked out in JavaScript, checks the CRM lists, the
  placeholder, the settings, the trigger and the goal view, runs it again (nothing
  changes), and runs `srca_crm_merge` as `srca_app` (moves, the chosen main email, a
  shared number kept once, notes joined and capped, refusals 22023/23503/42501).
  `tests/api/db-migrate.test.js` applies both files with `--migrate` to a fresh build
  and requires an identical catalog.
- The old app (commit `be23010`) on migrated databases: its API suite with its test
  helper building `schema.sql` + `seed.sql` (+ each file's extra seeds), then this
  migration, then the three settings the old tests assume put back (`show_example_data`
  true, `America/Denver`, `notification_email` null): 1362 of 1373 pass, 3 fail and 8
  are cancelled, all on the test side and each expected: `tests/api/checkins.test.js`
  `addReport` and `tests/api/public-results.test.js` `entry()` insert sent-back entries
  without a reason (the new CHECK refuses them: 1 failure and the 8 cancelled cases;
  this commit gives both a reason), `tests/api/data-screen.test.js` finds tables and
  columns its old descriptors do not describe, and `tests/api/db-migrate.test.js`'s
  phase 9 simulation does not know the new view (both updated in this commit). No app
  code failed. (A first run also failed the "example records disappear" test, because
  the draft file changed `srca_show_example_data()`'s fallback for a missing row to
  false; that change was dropped, so the function and services/settings.js agree.)
- Deadlock check (by the migration-safety review, on the design copy): with the old
  `LOCK TABLE` list a public query on `v_public_metrics`, `v_public_results` or
  `v_project_results` started between the lock and the view's replacement died with
  "deadlock detected"; with `v_public_metrics` locked first the same queries waited and
  then succeeded, five runs out of five.

`2026-12-03-users-last-seen-updated-at.sql` (the same day's review of the redesign), on
the same srca-pg, throwaway databases only:

- A database built from commit `be23010`'s `db/` with `seed.sql` and `seed-demo.sql`,
  then the two 2026-12-02 files and this one (the redesign file run twice): its catalog
  (the `tests/api/db-migrate.test.js` query plus owners and function settings, 9001
  entries) equals a fresh build of this commit's `db/schema.sql`.
- Every `npm test` repeats it: `tests/api/redesign-migration.test.js` starts from the old
  trigger, shows a last-active write moving `updated_at`, runs the file twice, then shows
  it no longer does while a name change still does; `tests/api/db-migrate.test.js`
  applies it with `--migrate` to a fresh build and requires an identical catalog.

The release after the verification fixes (DECISIONS §97: the amended item 10, the
runner's 5 s `lock_timeout` and notices, the start-up trigger check), 2026-12-02, on the
same srca-pg, throwaway databases only:

- A production stand-in built as production was: `db-init --seed-demo` from `4af5c83`,
  the three 2026-12-01 files with `--migrate`, then `5bd0a58`'s registry and both content
  loaders with `--apply` and the real content folder. The release's own `db-init`:
  `--check` printed 119 and the three files; image framing `Checked: 119`, the redesign
  `Checked: 133` (sha256 `c4f192dd…`, the two notices shown in step 4), the 2026-12-03
  file `Checked: 133`; `--check` then 133 and six files, every run exit code 0. The
  relations equal a fresh build of the release's `db/schema.sql` (132) plus
  `schema_migrations`. The indicators per real project are the table in step 4.
- With another session holding a lock on `media`, the image framing file run again (its
  row taken out of `schema_migrations` on a copy) stopped after 5 s with the lock
  timeout message shown in "When" and exit code 1.
- The release's `server.js` on a copy whose `users_set_updated_at` was put back to the
  old trigger exited at once with `The database is missing the trigger
  users.users_set_updated_at of 2026-12-03-users-last-seen-updated-at.sql …`.

`2026-12-04-final-polish.sql` and phase 10 (2026-12-02, the final polish at main
`d9a9c60`, whose tree equals `df90b63`), on the same srca-pg, throwaway databases only,
with the release's own `db-init`:

- The saved stand-in from before the redesign (production's shape, real content, staff
  use through 5bd0a58): `--check` 119 and the three 2026-12-01 files; image framing
  `Checked: 119`, the redesign 133, the 2026-12-03 file 133, the final-polish file
  `Checked: 143` (0.1 s, sha256 `8de8b46f…`, the one notice shown in step 4); `--check`
  then 143 and seven files. A second `--migrate` refused (exit code 2). The file run
  twice by hand left an identical catalog and identical data. The same as a
  non-superuser member of `srca_owner`, as on RDS.
- The migrated database equals a fresh build of the release's `db/schema.sql` (142,
  plus `schema_migrations`): 0-line `pg_dump --schema-only` diff and 0-line catalog
  diff (4,946 lines: grants, owners, triggers, functions, views, indexes). Only the
  physical column order differs where `ADD COLUMN` appends; no code depends on it.
- Data: 63 of 66 tables byte-identical in their original columns. Changed:
  `crm_contacts` (the opted-in contacts got `newsletter_opt_in_source` = `'form'` and a
  new `updated_at`), `settings` (+1 row, `show_example_projects` = false) and
  `schema_migrations`. The 12 public views return the same rows before and after.
- Its order checks refused a database without the redesign file ("Apply
  2026-12-02-admin-field-redesign.sql first …") and one without the 2026-12-03 file;
  both changed nothing. `2026-12-02-team-inbox.sql` applied cleanly after it.
- Locks: with a session holding a lock on `projects` it stopped after about 2 s with the
  lock timeout message, exit code 1, nothing changed. Under four visitors' loops on
  5bd0a58 one rehearsal applied it first time with no visitor error; another, with a
  heavier loop over the project pages, had 9 of 9 attempts end `deadlock detected`
  (nothing changed; 0 to 3 visitor errors each). With one request every 250 ms it
  applied first time.
- Phase 10 (`--seed-demo-only --phase 10`) added only example rows (10 projects, 69
  entries, 10 pictures, 10 map pins, 3 business profiles) and changed no existing row;
  a second run added nothing; the whole file, `--seed-demo` and phases 2, 3 and 9 were
  refused (exit code 2). With `show_example_projects` off none of it was public; with
  it on the totals stayed the same.
- The new app on a database without the file exited at once, naming 27 columns and the
  trigger `field_reports.field_reports_self_approval_admin_only`. 5bd0a58, the version
  before it, ran on the migrated database: smoke 11/11, 53 admin pages, its writes, and
  its own refusal of self-approval; its public pages read the same with phase 10 added.

Not tested locally: the real AWS endpoints, the CloudShell VPC environment itself, and
TLS against an actual RDS certificate. All three were then used for real on 2026-12-01,
when this procedure initialised the production database `srca` with `--seed-demo`
(`../docs/infrastructure.md`, "Production environment (built 2026-12-01)").
