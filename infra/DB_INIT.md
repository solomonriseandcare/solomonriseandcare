# Initialising the production database from AWS CloudShell

This builds the production database once: `db/roles.sql`, then `db/schema.sql` and
`db/seed.sql`, and `db/seed-demo.sql` for the demo (build spec §17.4). You run it from a
CloudShell VPC environment, because the RDS instance is in private subnets and accepts
connections only from `app-sg` and `cloudshell-sg`.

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
   `scripts/db-init.mjs`, the SQL files, the RDS certificate bundle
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

- **Add the demo data to an initialised database:**
  `node scripts/db-init.mjs --seed-demo-only`. `seed-demo.sql` skips rows that already
  exist, so a second run adds nothing.
- **Rotate `srca_app`'s password:** follow [`README.md`](README.md) step (l). In short:
  put a new value in `srca/prod/db-app`, then run
  `node scripts/db-init.mjs --sync-app-password` here, then restart the app servers
  (`aws elasticbeanstalk restart-app-server --environment-name srca-prod`). Elastic
  Beanstalk reads secrets only when an instance boots, on `update-environment` and on
  `restart-app-server`, so running instances keep the old password until the restart.
  New database connections fail between the last two steps, so do them back to back.

The RDS-managed master secret rotates on its own schedule. `db-init` reads its current
value every time, so rotation needs no action here.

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

Not tested locally: the real AWS endpoints, the CloudShell VPC environment itself, and
TLS against an actual RDS certificate. All three were then used for real on 2026-12-01,
when this procedure initialised the production database `srca` with `--seed-demo`
(`../docs/infrastructure.md`, "Production environment (built 2026-12-01)").
