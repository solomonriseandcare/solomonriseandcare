# Production deployment from AWS CloudShell

This is the ordered command sequence that builds SRCA production from an empty AWS
account. A person pastes each block into AWS CloudShell in the browser, signed in to
the console with an administrator role. No access keys are used. Build spec section 17
is the source for every decision here.

- Account: `366622680836`. Region: `ap-southeast-2` (Sydney).
- DNS for `solomonriseandcare.org` is on Cloudflare. Route 53 is not used.
- The ACM certificate for `solomonriseandcare.org` is already issued in
  `ap-southeast-2`. Its ARN is not in this repository: step (f) looks it up.
- SES: the domain identity, DKIM and the MAIL FROM domain `mail.solomonriseandcare.org`
  are verified. Production access was granted (checked 2026-12-01,
  `../docs/infrastructure.md`), so SES delivers to any address. Step (g2) checks this,
  and still covers the sandbox for a new account or Region.
- Production was built from this file on 2026-12-01 and runs at a hidden preview
  address until launch (`../docs/infrastructure.md`, "Production environment";
  `../docs/RUNBOOK.md`, "Launch checklist").

Operations that are not part of building production (health checks, the restore test
record, the hand-over checklist) are summarised in [`../docs/RUNBOOK.md`](../docs/RUNBOOK.md),
which links back to the steps here.

## Names

| Thing | Name |
|---|---|
| Network stack (`infra/vpc.yaml`) | `srca-prod-network`, parameter `EnvironmentName=srca-prod` |
| RDS instance | `srca-prod-db`, database `srca`, master user `srca_master` |
| Secrets | `srca/prod/db-app`, `srca/prod/app`, and the RDS-managed master secret (`rds!db-…`) |
| Instance role and instance profile | `srca-eb-ec2-role` (both) |
| Beanstalk service role | `aws-elasticbeanstalk-service-role` |
| Beanstalk application and environment | `srca-web`, `srca-prod` |
| Beanstalk address | `$EB_CNAME`. Block f.4 asks for `srca-prod.ap-southeast-2.elasticbeanstalk.com`; the environment built on 2026-12-01 has the random prefix `srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com`, so the preview stays hard to find (`../docs/infrastructure.md`) |

## Order

0. Prepare CloudShell and the variables file.
1. (a) Network stack.
2. (b) RDS instance.
3. (c) Secrets.
4. (d) IAM roles.
5. (e) Database initialisation: [`DB_INIT.md`](DB_INIT.md).
6. (f) Beanstalk application, version and environment.
7. (g) Wait for green and check health.
8. (g2) SES: sandbox status, sandbox recipients, a test send.
9. (h) Cloudflare DNS, including DMARC.
10. (i) Save the configuration and capture the IS 404 outputs.
11. (j) First admin (`create-admin`). Option 1 is easiest during step (e), while the
    VPC environment exists.
12. (j2) SRCA's own text and photos (`npm run content:client`), once the app is green.

Later: (k) redeploys and rollback, (l) rotating secrets, (m) teardown, (n) the restore
test (spec 15; run it at least once before hand-over).

## How to use the blocks

- Paste each block whole. Most blocks run inside `( … )` with `set -euo pipefail`. If a
  command fails, the block stops there and the CloudShell session stays open. Fix the
  cause and paste the same block again: blocks check what exists before they create it.
- No block prints a secret value. Secrets are generated inside a pipe or written to a
  file under `/tmp` with mode 600, which the block deletes. `/tmp` is not kept between
  CloudShell sessions; the home directory (1 GB) is.
- Shell variables do not survive from one block to the next. Every block starts with
  `source ~/srca-vars.sh`, which reads names, IDs and ARNs (never secret values) from
  AWS again. `srca_show` prints them.
- Do not use a CloudShell VPC environment for these steps. Use the default
  environment: it has internet access and the AWS APIs. Only step (e), the restore
  test (n), and optionally step (j), use a VPC environment.

---

## Step 0. Prepare

### 0.1 Build the bundle (on a developer machine)

From a clean checkout of the commit being released:

```bash
git status --short                          # must print nothing
test -f certs/rds-global-bundle.pem && echo "RDS CA bundle present"
npm run zip                                 # writes dist/srca-web.zip
```

`dist/srca-web.zip` is both the Beanstalk source bundle and the copy of the repository
that CloudShell uses (it contains `infra/`, `db/`, `.ebextensions/` and `.platform/`).

### 0.2 Open CloudShell

1. Sign in to the AWS console with the administrator role. Choose the Region
   **Asia Pacific (Sydney)**.
2. Open CloudShell (the terminal icon in the console's top bar).
3. **Actions → Upload file** and choose `dist/srca-web.zip`. It lands at
   `/home/cloudshell-user/srca-web.zip`.

### 0.3 Unpack and check the account

```bash
(
set -euo pipefail
test "$(aws sts get-caller-identity --query Account --output text)" = 366622680836 \
  || { echo "This is not account 366622680836. Stop."; false; }
rm -rf ~/srca && mkdir -p ~/srca && unzip -q ~/srca-web.zip -d ~/srca
ls ~/srca/infra ~/srca/infra/iam ~/srca/.ebextensions
node --version; jq --version; aws --version
)
```

### 0.4 Write the variables file

This writes `~/srca-vars.sh`. It holds names and reads IDs and ARNs from AWS each time
it is sourced, so it is correct at every step. Values that do not exist yet are empty.

```bash
cat > ~/srca-vars.sh <<'EOF'
# SRCA production: names, IDs and ARNs for AWS CloudShell (infra/README.md).
# No secret values. Source it again at any time: everything is re-read from AWS.
export AWS_REGION=ap-southeast-2 AWS_DEFAULT_REGION=ap-southeast-2 AWS_PAGER=""
export ACCOUNT_ID=366622680836 DOMAIN=solomonriseandcare.org
export STACK=srca-prod-network DB_ID=srca-prod-db APP_NAME=srca-web EB_ENV=srca-prod
export EC2_ROLE=srca-eb-ec2-role EB_SERVICE_ROLE=aws-elasticbeanstalk-service-role
export EB_BUCKET="elasticbeanstalk-ap-southeast-2-366622680836"

# Run a command; print its output, or nothing if it fails or prints "None".
_srca() { local v; v="$("$@" 2>/dev/null)" || v=""; [ "$v" = None ] && v=""; printf '%s' "$v"; }
_out() { _srca aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text; }

export VPC_ID="$(_out VpcId)"
export PUBLIC_SUBNETS="$(_out PublicSubnetIds)"
export PRIVATE_SUBNETS="$(_out PrivateSubnetIds)"
export PRIVATE_SUBNET_1="$(_out PrivateSubnet1Id)"
export ALB_SG="$(_out AlbSecurityGroupId)"
export APP_SG="$(_out AppSecurityGroupId)"
export DB_SG="$(_out DbSecurityGroupId)"
export CLOUDSHELL_SG="$(_out CloudShellSecurityGroupId)"
export DB_SUBNET_GROUP="$(_out DbSubnetGroupName)"
export DB_HOST="$(_srca aws rds describe-db-instances --db-instance-identifier "$DB_ID" \
  --query 'DBInstances[0].Endpoint.Address' --output text)"
export DB_MASTER_SECRET_ARN="$(_srca aws rds describe-db-instances --db-instance-identifier "$DB_ID" \
  --query 'DBInstances[0].MasterUserSecret.SecretArn' --output text)"
export DB_APP_SECRET_ARN="$(_srca aws secretsmanager describe-secret --secret-id srca/prod/db-app --query ARN --output text)"
export APP_SECRET_ARN="$(_srca aws secretsmanager describe-secret --secret-id srca/prod/app --query ARN --output text)"
export CERT_ARN="$(_srca aws acm list-certificates --certificate-statuses ISSUED \
  --includes '{"keyTypes":["RSA_2048","RSA_3072","RSA_4096","EC_prime256v1","EC_secp384r1"]}' \
  --query "CertificateSummaryList[?DomainName=='$DOMAIN'].CertificateArn | [0]" --output text)"
export SOLUTION_STACK="$(_srca aws elasticbeanstalk list-available-solution-stacks \
  --query "SolutionStacks[?starts_with(@, '64bit Amazon Linux 2023 ') && ends_with(@, ' running Node.js 24')] | [0]" \
  --output text)"
export EB_ENV_ID="$(_srca aws elasticbeanstalk describe-environments --application-name "$APP_NAME" \
  --environment-names "$EB_ENV" --no-include-deleted --query 'Environments[0].EnvironmentId' --output text)"
export EB_CNAME="$(_srca aws elasticbeanstalk describe-environments --application-name "$APP_NAME" \
  --environment-names "$EB_ENV" --no-include-deleted --query 'Environments[0].CNAME' --output text)"

srca_show() {
  local v
  for v in VPC_ID PUBLIC_SUBNETS PRIVATE_SUBNETS PRIVATE_SUBNET_1 ALB_SG APP_SG DB_SG CLOUDSHELL_SG \
           DB_SUBNET_GROUP DB_HOST DB_MASTER_SECRET_ARN DB_APP_SECRET_ARN APP_SECRET_ARN CERT_ARN \
           SOLUTION_STACK EB_ENV_ID EB_CNAME; do
    printf '%-21s %s\n' "$v" "${!v:-(not created yet)}"
  done
}
# srca_need VAR...: fail (return 1) if any of the named variables is empty.
srca_need() {
  local v missing=0
  for v in "$@"; do [ -n "${!v:-}" ] || { echo "Not set: $v. Run the step that creates it first."; missing=1; }; done
  return "$missing"
}
EOF
source ~/srca-vars.sh && srca_show
```

At this point only `SOLUTION_STACK` (and `CERT_ARN`, since the certificate exists)
should have values. `SOLUTION_STACK` must look like
`64bit Amazon Linux 2023 v6.x.y running Node.js 24`, the platform branch
"Node.js 24 running on 64bit Amazon Linux 2023". The first match is the newest version.

---

## (a) Network

`infra/vpc.yaml` creates the VPC `10.42.0.0/16`, two public and two private subnets in
two Availability Zones, the internet gateway (no NAT gateway), `alb-sg`, `app-sg`,
`db-sg`, `cloudshell-sg` and the DB subnet group.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
cd ~/srca
aws cloudformation validate-template --template-body file://infra/vpc.yaml --query Description --output text
aws cloudformation deploy \
  --stack-name "$STACK" \
  --template-file infra/vpc.yaml \
  --parameter-overrides EnvironmentName=srca-prod VpcCidr=10.42.0.0/16 \
  --tags Project=srca Environment=prod \
  --no-fail-on-empty-changeset
aws cloudformation describe-stacks --stack-name "$STACK" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output table
)
source ~/srca-vars.sh && srca_show
```

`deploy` creates the stack the first time and updates it later; with no changes it
does nothing. The stack exports `srca-prod-VpcId`, `-PublicSubnetIds`,
`-PrivateSubnetIds`, `-AlbSecurityGroupId`, `-AppSecurityGroupId`,
`-DbSecurityGroupId`, `-CloudShellSecurityGroupId` and `-DbSubnetGroupName`.

---

## (b) RDS for PostgreSQL

The block finds the newest PostgreSQL 17 minor version that RDS offers in Sydney,
checks that `db.t4g.micro` with gp3 storage is orderable for it, and creates the
instance if it does not exist.

| Setting | Value | Why |
|---|---|---|
| Engine | `postgres`, newest 17.x | Spec 17.4 asks for 17+. |
| Class, storage | `db.t4g.micro`, 20 GiB gp3, autoscaling up to 100 GiB | Photos are stored in Postgres, so the database grows. Autoscaling adds storage only when free space runs low, and costs nothing until then. |
| Availability | Single-AZ (`--no-multi-az`) | Multi-AZ is the documented option; `docs/COSTS.md` gives its price. |
| Network | Private subnets (DB subnet group), `db-sg`, `--no-publicly-accessible` | Only `app-sg` and `cloudshell-sg` reach port 5432. |
| Encryption | `--storage-encrypted` (default `aws/rds` key) | Spec 17.4. |
| Backups | 7 days, daily window 14:00–14:30 UTC (01:00 in Honiara) | Spec 15. |
| Maintenance | Sunday 15:00–15:30 UTC (Monday 02:00 in Honiara), minor upgrades automatic | Quiet hours for SRCA's field staff. |
| Deletion protection | On | Spec 17.4. Teardown (m) turns it off first. |
| Master password | `--manage-master-user-password`, user `srca_master` | RDS keeps the password in Secrets Manager and rotates it every 7 days. Nobody types it. |
| Server certificate CA | `rds-ca-rsa2048-g1` | Included in `certs/rds-global-bundle.pem`, which `src/db.js` verifies against. |
| Monitoring | Defaults | RDS turns on the Standard mode of CloudWatch Database Insights by default, which is free (7 days of history). Advanced mode, Enhanced Monitoring and log exports stay off. |
| Extended Support | `open-source-rds-extended-support-disabled` | Keeps RDS Extended Support, a paid add-on after a major version's end of standard support, from starting without a decision. |

**Parameter group.** The default group (`default.postgres17`) is enough. On RDS for
PostgreSQL 15 and later, `rds.force_ssl` defaults to 1, so connections without TLS are
already refused. The last command below shows the value; expect `1`.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need DB_SG DB_SUBNET_GROUP
PG_VERSION="$(aws rds describe-db-engine-versions --engine postgres --db-parameter-group-family postgres17 \
  --query 'DBEngineVersions[].EngineVersion' --output text | tr '\t' '\n' | sort -V | tail -n 1)"
echo "Newest PostgreSQL 17 version in ap-southeast-2: $PG_VERSION"
test "$(aws rds describe-orderable-db-instance-options --engine postgres --engine-version "$PG_VERSION" \
  --db-instance-class db.t4g.micro --query "length(OrderableDBInstanceOptions[?StorageType=='gp3'])" \
  --output text)" -gt 0 || { echo "db.t4g.micro with gp3 is not orderable for $PG_VERSION"; false; }

if aws rds describe-db-instances --db-instance-identifier "$DB_ID" >/dev/null 2>&1; then
  echo "$DB_ID already exists; not creating it again."
else
  aws rds create-db-instance \
    --db-instance-identifier "$DB_ID" \
    --engine postgres --engine-version "$PG_VERSION" \
    --db-instance-class db.t4g.micro \
    --allocated-storage 20 --storage-type gp3 --max-allocated-storage 100 \
    --no-multi-az --no-publicly-accessible --storage-encrypted \
    --db-subnet-group-name "$DB_SUBNET_GROUP" --vpc-security-group-ids "$DB_SG" \
    --db-name srca --master-username srca_master --manage-master-user-password \
    --backup-retention-period 7 --preferred-backup-window 14:00-14:30 \
    --preferred-maintenance-window sun:15:00-sun:15:30 \
    --auto-minor-version-upgrade --deletion-protection --copy-tags-to-snapshot \
    --ca-certificate-identifier rds-ca-rsa2048-g1 \
    --engine-lifecycle-support open-source-rds-extended-support-disabled \
    --tags Key=Project,Value=srca Key=Environment,Value=prod \
    --query 'DBInstance.[DBInstanceIdentifier,DBInstanceStatus,EngineVersion]' --output text
fi

echo "Waiting for $DB_ID to become available (usually 10 to 20 minutes)..."
for i in 1 2 3; do aws rds wait db-instance-available --db-instance-identifier "$DB_ID" && break; done
Q='DBInstances[0].{Status:DBInstanceStatus,Endpoint:Endpoint.Address,Port:Endpoint.Port,Engine:EngineVersion'
Q+=',Class:DBInstanceClass,StorageGiB:AllocatedStorage,MaxStorageGiB:MaxAllocatedStorage,MultiAZ:MultiAZ'
Q+=',Public:PubliclyAccessible,Encrypted:StorageEncrypted,BackupDays:BackupRetentionPeriod'
Q+=',DeletionProtection:DeletionProtection,CA:CACertificateIdentifier'
Q+=',ParameterGroup:DBParameterGroups[0].DBParameterGroupName,MasterSecret:MasterUserSecret.SecretArn}'
aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query "$Q" --output table
aws rds describe-db-parameters --db-parameter-group-name default.postgres17 \
  --query "Parameters[?ParameterName=='rds.force_ssl'].[ParameterName,ParameterValue]" --output text
)
source ~/srca-vars.sh && srca_show
```

If the wait loop ends and the status is not `available`, look at
`aws rds describe-events --source-identifier srca-prod-db --source-type db-instance`.

---

## (c) Secrets

Two secrets, created only if they do not exist (pasting the block again never changes a
value):

- `srca/prod/db-app` = `{"username":"srca_app","password":"…"}`. The password is 40
  random letters and digits from `aws secretsmanager get-random-password`
  (`--exclude-punctuation`, so it needs no quoting anywhere). It goes straight from the
  pipe into the file; no shell variable holds it.
- `srca/prod/app` = `{"SESSION_SECRET","MFA_ENC_KEY","IP_HASH_SALT"}`.
  `SESSION_SECRET` is 48 random bytes, `MFA_ENC_KEY` exactly 32 random bytes and
  `IP_HASH_SALT` 32 random bytes, each base64-encoded by `openssl rand -base64`. The
  values only exist in `jq`'s environment. `src/config.js` checks the same rules at
  boot (SESSION_SECRET at least 32 characters, MFA_ENC_KEY decodes to 32 bytes,
  IP_HASH_SALT at least 16 characters).

```bash
(
set -euo pipefail
source ~/srca-vars.sh
umask 077
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT

if aws secretsmanager describe-secret --secret-id srca/prod/db-app >/dev/null 2>&1; then
  echo "srca/prod/db-app exists; keeping its value."
else
  aws secretsmanager get-random-password --password-length 40 --exclude-punctuation \
      --require-each-included-type --query RandomPassword --output text \
    | jq -R '{username: "srca_app", password: .}' > "$tmp"
  aws secretsmanager create-secret --name srca/prod/db-app \
    --description "SRCA production: the app's database login (srca_app)" \
    --secret-string "file://$tmp" --tags Key=Project,Value=srca --query ARN --output text
fi

if aws secretsmanager describe-secret --secret-id srca/prod/app >/dev/null 2>&1; then
  echo "srca/prod/app exists; keeping its value."
else
  SESSION_SECRET="$(openssl rand -base64 48)" MFA_ENC_KEY="$(openssl rand -base64 32)" \
  IP_HASH_SALT="$(openssl rand -base64 32)" \
    jq -n '{SESSION_SECRET: env.SESSION_SECRET, MFA_ENC_KEY: env.MFA_ENC_KEY, IP_HASH_SALT: env.IP_HASH_SALT}' > "$tmp"
  test "$(jq -r .MFA_ENC_KEY "$tmp" | base64 -d | wc -c)" -eq 32
  aws secretsmanager create-secret --name srca/prod/app \
    --description "SRCA production: session, MFA encryption and IP hashing keys" \
    --secret-string "file://$tmp" --tags Key=Project,Value=srca --query ARN --output text
fi
rm -f "$tmp"
for s in srca/prod/db-app srca/prod/app; do
  aws secretsmanager describe-secret --secret-id "$s" --query '[Name,ARN]' --output text
done
)
source ~/srca-vars.sh && srca_show
```

The ARNs end in `-` plus 6 random characters that Secrets Manager adds. Beanstalk needs
the full ARN; `~/srca-vars.sh` reads it as `DB_APP_SECRET_ARN` and `APP_SECRET_ARN`.

---

## (d) IAM

**Instance role `srca-eb-ec2-role`** (least privilege, spec 17.6; details in
[`iam/README.md`](iam/README.md)):

- trust policy `infra/iam/ec2-trust-policy.json` (EC2 only);
- managed policy `arn:aws:iam::aws:policy/AWSElasticBeanstalkWebTier`;
- inline policy `infra/iam/srca-eb-ec2-role-policy.json`: `secretsmanager:GetSecretValue`
  on `srca/prod/db-app-??????` and `srca/prod/app-??????` only, `ses:SendEmail` /
  `ses:SendRawEmail` for From addresses at the domain, `ce:GetCostAndUsage` on `*`
  (statement `ReadMonthlyCostsForTheAdmin`: read-only AWS
  costs for the admin's Spending & traffic page, added December 2026; Cost Explorer has
  no resource-level permissions), and an explicit Deny on the Marketplace and Bedrock
  actions that the managed policy grants and the app never uses. The file already contains the account and Region; `??????` matches exactly the
  6-character suffix, so the file needs no editing. The block proves it with the IAM
  policy simulator.
- an instance profile with the same name.

**Service role `aws-elasticbeanstalk-service-role`**. The console creates it the first
time someone creates an environment there; the CLI does not. The block creates it if it
is missing, with the trust policy and the two managed policies from the Elastic
Beanstalk guide ("Managing Elastic Beanstalk service roles"):
`arn:aws:iam::aws:policy/service-role/AWSElasticBeanstalkEnhancedHealth` and
`arn:aws:iam::aws:policy/AWSElasticBeanstalkManagedUpdatesCustomerRolePolicy`.
(`AWSElasticBeanstalkService` is deprecated.) Attaching a policy that is already
attached changes nothing.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
cd ~/srca

# --- Instance role and instance profile ---
if ! aws iam get-role --role-name "$EC2_ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$EC2_ROLE" \
    --assume-role-policy-document file://infra/iam/ec2-trust-policy.json \
    --description "SRCA Elastic Beanstalk instances (srca-prod)" \
    --tags Key=Project,Value=srca --query Role.Arn --output text
  aws iam wait role-exists --role-name "$EC2_ROLE"
fi
aws iam attach-role-policy --role-name "$EC2_ROLE" \
  --policy-arn arn:aws:iam::aws:policy/AWSElasticBeanstalkWebTier
aws iam put-role-policy --role-name "$EC2_ROLE" --policy-name srca-eb-ec2-role-policy \
  --policy-document file://infra/iam/srca-eb-ec2-role-policy.json
if ! aws iam get-instance-profile --instance-profile-name "$EC2_ROLE" >/dev/null 2>&1; then
  aws iam create-instance-profile --instance-profile-name "$EC2_ROLE" \
    --query InstanceProfile.Arn --output text
  aws iam wait instance-profile-exists --instance-profile-name "$EC2_ROLE"
fi
if [ "$(aws iam get-instance-profile --instance-profile-name "$EC2_ROLE" \
      --query 'length(InstanceProfile.Roles)' --output text)" = 0 ]; then
  aws iam add-role-to-instance-profile --instance-profile-name "$EC2_ROLE" --role-name "$EC2_ROLE"
fi

# --- Beanstalk service role ---
if ! aws iam get-role --role-name "$EB_SERVICE_ROLE" >/dev/null 2>&1; then
  trust="$(mktemp)"
  cat > "$trust" <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "elasticbeanstalk.amazonaws.com" },
      "Action": "sts:AssumeRole",
      "Condition": { "StringEquals": { "sts:ExternalId": "elasticbeanstalk" } }
    }
  ]
}
JSON
  aws iam create-role --role-name "$EB_SERVICE_ROLE" --assume-role-policy-document "file://$trust" \
    --description "Elastic Beanstalk service role" --query Role.Arn --output text
  rm -f "$trust"
  aws iam wait role-exists --role-name "$EB_SERVICE_ROLE"
fi
aws iam attach-role-policy --role-name "$EB_SERVICE_ROLE" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSElasticBeanstalkEnhancedHealth
aws iam attach-role-policy --role-name "$EB_SERVICE_ROLE" \
  --policy-arn arn:aws:iam::aws:policy/AWSElasticBeanstalkManagedUpdatesCustomerRolePolicy

# --- Evidence of least privilege: expect allowed, allowed, implicitDeny ---
srca_need DB_APP_SECRET_ARN APP_SECRET_ARN DB_MASTER_SECRET_ARN
aws iam simulate-principal-policy \
  --policy-source-arn "arn:aws:iam::${ACCOUNT_ID}:role/${EC2_ROLE}" \
  --action-names secretsmanager:GetSecretValue \
  --resource-arns "$DB_APP_SECRET_ARN" "$APP_SECRET_ARN" "$DB_MASTER_SECRET_ARN" \
  --query 'EvaluationResults[].[EvalResourceName,EvalDecision]' --output table

# --- The managed policy's Marketplace and Bedrock actions: expect explicitDeny for each ---
aws iam simulate-principal-policy \
  --policy-source-arn "arn:aws:iam::${ACCOUNT_ID}:role/${EC2_ROLE}" \
  --action-names aws-marketplace:Subscribe aws-marketplace:Unsubscribe aws-marketplace:ViewSubscriptions \
    bedrock:ListFoundationModels \
  --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output table
aws iam simulate-principal-policy \
  --policy-source-arn "arn:aws:iam::${ACCOUNT_ID}:role/${EC2_ROLE}" \
  --action-names bedrock:InvokeModel \
  --resource-arns "arn:aws:bedrock:${AWS_REGION}::foundation-model/anthropic.claude-3-haiku-20240307-v1:0" \
  --query 'EvaluationResults[].[EvalActionName,EvalResourceName,EvalDecision]' --output table
# --- Cost Explorer read for Spending & traffic: expect allowed ---
aws iam simulate-principal-policy \
  --policy-source-arn "arn:aws:iam::${ACCOUNT_ID}:role/${EC2_ROLE}" \
  --action-names ce:GetCostAndUsage \
  --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output table
aws iam list-attached-role-policies --role-name "$EC2_ROLE" --output table
aws iam list-role-policies --role-name "$EC2_ROLE" --output table
)
```

The simulator output is good evidence of least privilege for the IS 404 PDF: the
instances may read the two app secrets and not the database master secret, and the
managed policy's Marketplace and Bedrock actions show `explicitDeny`. The Bedrock
resource is a model ARN that the managed policy's Allow matches, so `explicitDeny`
there shows the Deny statement at work rather than a simple absence of permission.
Step (g2) simulates the SES statement.

### (d2) Let the app read AWS costs (added December 2026)

The admin's **Spending & traffic** page (DECISIONS §87) shows this month's hosting cost
from the AWS Cost Explorer API, copied once a day (job `costs.fetch`, 06:00 UTC; one
`GetCostAndUsage` call, US$0.01, about US$0.30 a month; an admin's **Check now** adds at
most one an hour). Until the permission exists the page says "Not connected yet" and
nothing else is affected. On an environment built before December 2026, **Julian**
applies it (his AWS sign-in), from `~/srca` in CloudShell after unpacking the release:

1. **Billing and Cost Management → Cost Explorer**: turn Cost Explorer on if it is not
   on yet (one time; figures appear within about a day).
2. Put the updated inline policy on the instance role and check it:
   `aws iam put-role-policy --role-name "$EC2_ROLE" --policy-name srca-eb-ec2-role-policy
   --policy-document file://infra/iam/srca-eb-ec2-role-policy.json`, then the Cost
   Explorer simulator lines of the (d) block (expect `allowed` for `ce:GetCostAndUsage`). The
   full block, with why each action is there, is in
   [`iam/README.md`](iam/README.md) ("ReadMonthlyCostsForTheAdmin").
3. In the admin, open **Spending & traffic** and choose **Check now**. "Costs copied from
   AWS" confirms it.
4. Optional: set the AWS Budgets alert to US$70 a month, the figure the page shows (it
   was set at US$25 when the environment was built, `docs/infrastructure.md`).

No restart and no environment change are needed: `COST_EXPLORER` is unset (`auto`, on in
production).

---

## (e) Initialise the database

Follow [`DB_INIT.md`](DB_INIT.md). It runs `db/roles.sql`, `db/schema.sql` and
`db/seed.sql` (and, for the course demo, `db/seed-demo.sql`) from a CloudShell VPC
environment (`srca-dbinit`) in `srca-prod-private-1` with `cloudshell-sg`, and sets
`srca_app`'s password from `srca/prod/db-app`. Do it before step (f): `/api/health`
does not touch the database, so an environment can turn green while every real page
fails on an empty database.

`DB_INIT.md` creates a temporary stack `srca-prod-dbinit-endpoints` (an S3 gateway
endpoint and a Secrets Manager interface endpoint, billed by the hour) and a bucket
`srca-prod-dbinit-366622680836`, and its step 7 deletes both. **If you will create the
first admin from the VPC environment (step (j), option 1), do that before
`DB_INIT.md` step 7**, while the endpoints, the bucket and the VPC environment still
exist. The invite link stays valid for 7 days, so it can be made before the site is
live.

`DB_INIT.md` looks up its own values. For reference, these are the same values from
`~/srca-vars.sh`:

```bash
source ~/srca-vars.sh
printf 'DB_HOST              %s\nMASTER SECRET ARN    %s\nPRIVATE SUBNET 1     %s\ncloudshell-sg        %s\nVPC                  %s\n' \
  "$DB_HOST" "$DB_MASTER_SECRET_ARN" "$PRIVATE_SUBNET_1" "$CLOUDSHELL_SG" "$VPC_ID"
```

---

## (f) Elastic Beanstalk

### f.1 Application and application version

Creates the Beanstalk S3 bucket (or returns the existing one), the application, uploads
`~/srca-web.zip` and registers it as a new application version. `--process` makes
Beanstalk validate `.ebextensions` before anything is deployed. The version label is
saved in `~/srca-version` for f.4 and (k).

```bash
(
set -euo pipefail
source ~/srca-vars.sh
test "$(aws elasticbeanstalk create-storage-location --query S3Bucket --output text)" = "$EB_BUCKET"
if [ "$(aws elasticbeanstalk describe-applications --application-names "$APP_NAME" \
      --query 'length(Applications)' --output text)" = 0 ]; then
  aws elasticbeanstalk create-application --application-name "$APP_NAME" \
    --description "SRCA public website, staff admin and field app" \
    --tags Key=Project,Value=srca --query Application.ApplicationArn --output text
fi
VERSION="v$(jq -r .version ~/srca/package.json)-$(date -u +%Y%m%d-%H%M)"
aws s3 cp ~/srca-web.zip "s3://$EB_BUCKET/$APP_NAME/$VERSION.zip" --only-show-errors
aws elasticbeanstalk create-application-version --application-name "$APP_NAME" \
  --version-label "$VERSION" --description "srca-web.zip uploaded $(date -u +%FT%TZ)" \
  --source-bundle "S3Bucket=$EB_BUCKET,S3Key=$APP_NAME/$VERSION.zip" --process \
  --query 'ApplicationVersion.[VersionLabel,Status]' --output text
status=""
for i in $(seq 60); do
  status="$(aws elasticbeanstalk describe-application-versions --application-name "$APP_NAME" \
    --version-labels "$VERSION" --query 'ApplicationVersions[0].Status' --output text)"
  case "${status,,}" in processing|building) sleep 5 ;; *) break ;; esac
done
echo "Application version $VERSION: $status"
[ "${status,,}" = processed ] || {
  aws elasticbeanstalk describe-events --application-name "$APP_NAME" --version-label "$VERSION" \
    --query 'Events[].[EventDate,Severity,Message]' --output text
  false
}
echo "$VERSION" > ~/srca-version
)
```

### f.2 The certificate

`~/srca-vars.sh` finds the issued certificate whose domain name is
`solomonriseandcare.org` (`aws acm list-certificates` only lists RSA 2048 certificates
unless `--includes keyTypes` asks for others, so the variables file asks for all
common key types). This shows which names it covers. Step (h) depends on whether
`www.solomonriseandcare.org` is among them.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
if [ -z "$CERT_ARN" ]; then
  aws acm list-certificates \
    --includes '{"keyTypes":["RSA_2048","RSA_3072","RSA_4096","EC_prime256v1","EC_secp384r1"]}' \
    --query 'CertificateSummaryList[].[DomainName,Status,CertificateArn]' --output table
  echo "No ISSUED certificate with domain name $DOMAIN in ap-southeast-2. Stop here."; false
fi
Q='Certificate.{Arn:CertificateArn,Domain:DomainName,Names:join(`, `,SubjectAlternativeNames || `[]`)'
Q+=',Status:Status,Key:KeyAlgorithm,Expires:NotAfter,InUseBy:join(`, `,InUseBy || `[]`)}'
aws acm describe-certificate --certificate-arn "$CERT_ARN" --query "$Q" --output table
)
```

### f.3 Option settings

This writes `~/srca-eb-options.json` with `jq` from the variables, then prints it (it
holds IDs, ARNs and plain settings, no secret values). These settings are applied
directly to the environment, so they take precedence over the same options in
`.ebextensions/01-options.config` (which uses `XXXXXX` and `REPLACE-…` placeholders for
the secret ARNs and the certificate). Everything that is the same in every environment
(health check path `/api/health`, the HTTP and HTTPS listener details, the TLS policy,
`RollingWithAdditionalBatch` deployments, enhanced health, `PORT=8080`) stays in
`.ebextensions`.

| Namespace | Options set here |
|---|---|
| `aws:ec2:vpc` | `VPCId`; `Subnets` and `ELBSubnets` = the two public subnets; `ELBScheme=public`; `AssociatePublicIpAddress=true` (instances call SES and Secrets Manager directly, because there is no NAT gateway) |
| `aws:elasticbeanstalk:environment` | `EnvironmentType=LoadBalanced`, `LoadBalancerType=application` (both can only be set at creation), `ServiceRole` |
| `aws:ec2:instances` | `InstanceTypes=t4g.small`, `SupportedArchitectures=arm64` |
| `aws:autoscaling:asg` | `MinSize=1`, `MaxSize=2` (the two subnets are in two AZs) |
| `aws:autoscaling:launchconfiguration` | `IamInstanceProfile=srca-eb-ec2-role`, `SecurityGroups=app-sg`, `DisableDefaultEC2SecurityGroup=true` |
| `aws:elbv2:loadbalancer` | `SecurityGroups=alb-sg` |
| `aws:elbv2:listener:443` | `ListenerEnabled=true`, `Protocol=HTTPS`, `SSLCertificateArns`=the ACM certificate |
| `aws:elasticbeanstalk:cloudwatch:logs` | `StreamLogs=true`, `RetentionInDays=14`, `DeleteOnTerminate=false` (the app writes JSON lines to stdout) |
| `aws:elasticbeanstalk:application:environmentsecrets` | `DB_USERNAME`, `DB_PASSWORD` → `srca/prod/db-app` keys `username`, `password`; `SESSION_SECRET`, `MFA_ENC_KEY`, `IP_HASH_SALT` → the keys of `srca/prod/app` |
| `aws:elasticbeanstalk:application:environment` | `NODE_ENV=production`, `DB_HOST`, `DB_PORT=5432`, `DB_NAME=srca`, `DB_SSL=true`, `AWS_REGION=ap-southeast-2`, `EMAIL_MODE=ses`, `MAIL_FROM=contact@solomonriseandcare.org`, `MAIL_REPLY_TO=contact@solomonriseandcare.org`, `PUBLIC_BASE_URL=https://solomonriseandcare.org`, `STAFF_TZ=Pacific/Guadalcanal`, `TWA_PACKAGE_NAME=org.solomonriseandcare.field`, `TWA_SHA256_FINGERPRINTS=` (empty) |

Notes:

- **Secret ARNs.** Each environment secret uses the JSON-key form from the Elastic
  Beanstalk guide ("Extracting JSON keys from Secrets Manager secrets"):
  `arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:srca/prod/db-app-AbCdEf:password`.
  It needs a platform version released on or after 13 January 2026; the current
  Node.js 24 platform qualifies. Beanstalk reads the values only when an instance
  boots, on `update-environment` and on `restart-app-server` (see (l)).
- **Security groups.** This follows Example 3 of the Elastic Beanstalk guide
  ("Configuring Amazon EC2 security groups and instance types using the AWS CLI"),
  the load-balanced environment with `DisableDefaultEC2SecurityGroup=true`: the
  instances get `SecurityGroups=app-sg` and the load balancer gets
  `aws:elbv2:loadbalancer SecurityGroups=alb-sg`. With the default group disabled,
  Beanstalk does not create its own instance security group, and the guide says it
  validates that the instance groups admit traffic from the load balancer's groups.
  `app-sg` already allows port 80 from `alb-sg` (`infra/vpc.yaml`). Disabling the
  default group keeps the PDF diagram to the four groups of spec 17.2. The option
  `aws:elbv2:loadbalancer ManagedSecurityGroup` is left out on purpose: the guide says
  that with it, Beanstalk "adds a rule to the security group of your instances", and
  `app-sg` belongs to the `srca-prod-network` stack, which already holds that exact
  rule (a duplicate could fail the environment, or Beanstalk could later remove the
  stack's rule). The guide does not say whether Beanstalk, without that option, also
  creates a load balancer group of its own. Step (g) block 3 checks both groups and
  the network stack; the troubleshooting table there says what to do.
- **TWA_SHA256_FINGERPRINTS** may be empty: `src/config.js` defaults it to an empty
  list (empty values count as unset). Set it after the Play app exists
  ([`../twa/README.md`](../twa/README.md)).
- **MAIL_FROM** is the bare address `contact@solomonriseandcare.org` (the team mailbox
  in Google Workspace, where replies land; it was `hello@` until the admin redesign,
  DECISIONS §81), which `src/config.js` accepts. **MAIL_REPLY_TO** sends the same
  address as the Reply-To of every email. The Elastic Beanstalk guide ("Environment property limits")
  allows only letters, digits, white space and `_ . : / = + \ - @ ' "` in property
  values, so a sender name in the usual form
  `Solomon Rise & Care Association <contact@solomonriseandcare.org>` is outside it (`&`,
  `<` and `>`). Recipients see the address without a name. Optional, untested: change
  the `MAIL_FROM=` line below to that full form and paste f.3 and f.4 (or apply it with
  `update-environment`, end of (k)); if Beanstalk rejects it, go back to the bare
  address. The lasting fix asked for in
  [`../docs/DECISIONS.md`](../docs/DECISIONS.md) §42 now exists: an optional
  `MAIL_FROM_NAME` property without `&` (for example `Solomon Rise and Care
  Association`) that the app combines with the bare address (DECISIONS §81).
- **STAFF_TZ** is `Pacific/Guadalcanal` (Solomon Islands time) since the admin redesign
  (DECISIONS §85); the database's `staff_time_zone` setting wins once it is readable.
- **MAP_TILES_URL** (the satellite map's tile address with its key) is not set here: it
  is an environment secret added later, in (k) "The admin and field app redesign
  release", because property values cannot hold `{`, `}` or `?`.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need VPC_ID PUBLIC_SUBNETS APP_SG ALB_SG CERT_ARN DB_HOST DB_APP_SECRET_ARN APP_SECRET_ARN
MAIL_FROM='contact@solomonriseandcare.org'
jq -n \
  --arg vpc "$VPC_ID" --arg subnets "$PUBLIC_SUBNETS" \
  --arg app_sg "$APP_SG" --arg alb_sg "$ALB_SG" \
  --arg profile "$EC2_ROLE" --arg service_role "$EB_SERVICE_ROLE" \
  --arg cert "$CERT_ARN" --arg db_host "$DB_HOST" \
  --arg db_secret "$DB_APP_SECRET_ARN" --arg app_secret "$APP_SECRET_ARN" \
  --arg mail_from "$MAIL_FROM" '
  def opt($ns; $name; $value): {Namespace: $ns, OptionName: $name, Value: $value};
  def prop($name; $value): opt("aws:elasticbeanstalk:application:environment"; $name; $value);
  def secret($name; $arn; $key): opt("aws:elasticbeanstalk:application:environmentsecrets"; $name; "\($arn):\($key)");
  [
    opt("aws:ec2:vpc"; "VPCId"; $vpc),
    opt("aws:ec2:vpc"; "Subnets"; $subnets),
    opt("aws:ec2:vpc"; "ELBSubnets"; $subnets),
    opt("aws:ec2:vpc"; "ELBScheme"; "public"),
    opt("aws:ec2:vpc"; "AssociatePublicIpAddress"; "true"),
    opt("aws:elasticbeanstalk:environment"; "EnvironmentType"; "LoadBalanced"),
    opt("aws:elasticbeanstalk:environment"; "LoadBalancerType"; "application"),
    opt("aws:elasticbeanstalk:environment"; "ServiceRole"; $service_role),
    opt("aws:ec2:instances"; "InstanceTypes"; "t4g.small"),
    opt("aws:ec2:instances"; "SupportedArchitectures"; "arm64"),
    opt("aws:autoscaling:asg"; "MinSize"; "1"),
    opt("aws:autoscaling:asg"; "MaxSize"; "2"),
    opt("aws:autoscaling:launchconfiguration"; "IamInstanceProfile"; $profile),
    opt("aws:autoscaling:launchconfiguration"; "SecurityGroups"; $app_sg),
    opt("aws:autoscaling:launchconfiguration"; "DisableDefaultEC2SecurityGroup"; "true"),
    opt("aws:elbv2:loadbalancer"; "SecurityGroups"; $alb_sg),
    opt("aws:elbv2:listener:443"; "ListenerEnabled"; "true"),
    opt("aws:elbv2:listener:443"; "Protocol"; "HTTPS"),
    opt("aws:elbv2:listener:443"; "SSLCertificateArns"; $cert),
    opt("aws:elasticbeanstalk:cloudwatch:logs"; "StreamLogs"; "true"),
    opt("aws:elasticbeanstalk:cloudwatch:logs"; "RetentionInDays"; "14"),
    opt("aws:elasticbeanstalk:cloudwatch:logs"; "DeleteOnTerminate"; "false"),
    secret("DB_USERNAME"; $db_secret; "username"),
    secret("DB_PASSWORD"; $db_secret; "password"),
    secret("SESSION_SECRET"; $app_secret; "SESSION_SECRET"),
    secret("MFA_ENC_KEY"; $app_secret; "MFA_ENC_KEY"),
    secret("IP_HASH_SALT"; $app_secret; "IP_HASH_SALT"),
    prop("NODE_ENV"; "production"),
    prop("DB_HOST"; $db_host),
    prop("DB_PORT"; "5432"),
    prop("DB_NAME"; "srca"),
    prop("DB_SSL"; "true"),
    prop("AWS_REGION"; "ap-southeast-2"),
    prop("EMAIL_MODE"; "ses"),
    prop("MAIL_FROM"; $mail_from),
    prop("MAIL_REPLY_TO"; $mail_from),
    prop("PUBLIC_BASE_URL"; "https://solomonriseandcare.org"),
    prop("STAFF_TZ"; "Pacific/Guadalcanal"),
    prop("TWA_PACKAGE_NAME"; "org.solomonriseandcare.field"),
    prop("TWA_SHA256_FINGERPRINTS"; "")
  ]' > ~/srca-eb-options.json
jq -r '.[] | "\(.Namespace)  \(.OptionName) = \(.Value)"' ~/srca-eb-options.json
)
```

### f.4 Create the environment

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need SOLUTION_STACK
test -s ~/srca-eb-options.json && test -s ~/srca-version
VERSION="$(cat ~/srca-version)"
echo "Platform: $SOLUTION_STACK"
echo "Version:  $VERSION"
if [ -n "$EB_ENV_ID" ]; then
  echo "$EB_ENV already exists ($EB_ENV_ID). Deploy new versions with step (k)."
else
  test "$(aws elasticbeanstalk check-dns-availability --cname-prefix "$EB_ENV" \
    --query Available --output text)" = True \
    || { echo "$EB_ENV.ap-southeast-2.elasticbeanstalk.com is taken."; false; }
  aws elasticbeanstalk create-environment \
    --application-name "$APP_NAME" --environment-name "$EB_ENV" --cname-prefix "$EB_ENV" \
    --solution-stack-name "$SOLUTION_STACK" --version-label "$VERSION" \
    --option-settings "file://$HOME/srca-eb-options.json" \
    --tags Key=Project,Value=srca Key=Environment,Value=prod \
    --query '[EnvironmentId,Status,CNAME]' --output text
fi
)
```

If it fails at once with "instance profile … not found", IAM has not finished
propagating the new profile: wait a minute and paste f.4 again.

The production environment was created on 2026-12-01 with a random name prefix in
place of `--cname-prefix "$EB_ENV"`, so its address is
`srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com` (`../docs/infrastructure.md`). Every
later block reads the address from AWS as `$EB_CNAME`, so nothing else depends on the
prefix.

---

## (g) Wait for green and check health

Creating the load balancer and the first instance takes about 10 minutes. The wait
command polls every 20 seconds for up to about 7 minutes; the block tries three times.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
aws elasticbeanstalk describe-environments --environment-names "$EB_ENV" --no-include-deleted \
  --query 'Environments[0].{Status:Status,Health:Health,HealthStatus:HealthStatus,CNAME:CNAME,Version:VersionLabel,Platform:SolutionStackName}' \
  --output table
aws elasticbeanstalk describe-events --environment-name "$EB_ENV" --max-items 15 \
  --query 'Events[].[EventDate,Severity,Message]' --output text
)
```

Expect `Status Ready`, `Health Green`, `HealthStatus Ok`. Then check from CloudShell.
Before DNS moves, `--connect-to` sends the request for `solomonriseandcare.org` to the
Beanstalk name, so the real certificate is tested:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need EB_CNAME
echo "1. HTTP on the load balancer (expect 301 -> https://...):"
curl -sS -o /dev/null -w '%{http_code} -> %{redirect_url}\n' "http://$EB_CNAME/api/health" || true
echo "2. HTTPS health with the real certificate (expect {\"ok\":true,...}):"
curl -sS --connect-to "$DOMAIN:443:$EB_CNAME:443" "https://$DOMAIN/api/health" || true; echo
echo "3. Home page, which reads the database (expect 200):"
curl -sS -o /dev/null -w '%{http_code}\n' --connect-to "$DOMAIN:443:$EB_CNAME:443" "https://$DOMAIN/" || true
echo "4. Digital Asset Links file (expect 200 application/json):"
curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' --connect-to "$DOMAIN:443:$EB_CNAME:443" \
  "https://$DOMAIN/.well-known/assetlinks.json" || true
echo "5. Instances:"
aws elasticbeanstalk describe-instances-health --environment-name "$EB_ENV" \
  --attribute-names HealthStatus Color Causes AvailabilityZone InstanceType \
  --query 'InstanceHealthList[].[InstanceId,AvailabilityZone,InstanceType,HealthStatus,join(`; `,Causes || `[]`)]' \
  --output text
)
```

**Block 3: security groups.** This checks what f.3's security group settings produced
(see the f.3 note) and that the network stack's groups are unchanged.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need EB_ENV_ID VPC_ID ALB_SG APP_SG
LB="$(aws elasticbeanstalk describe-environment-resources --environment-name "$EB_ENV" \
  --query 'EnvironmentResources.LoadBalancers[0].Name' --output text)"
case "$LB" in arn:*) LB_SEL=(--load-balancer-arns "$LB") ;; *) LB_SEL=(--names "$LB") ;; esac
echo "1. Load balancer security groups (expect only $ALB_SG):"
aws elbv2 describe-load-balancers "${LB_SEL[@]}" --query 'LoadBalancers[0].SecurityGroups' --output text
echo "2. Instance security groups (expect only $APP_SG on each instance):"
aws ec2 describe-instances \
  --filters "Name=tag:elasticbeanstalk:environment-id,Values=$EB_ENV_ID" "Name=instance-state-name,Values=running" \
  --query 'Reservations[].Instances[].[InstanceId,join(`, `,SecurityGroups[].GroupId)]' --output text
echo "3. Inbound rules of app-sg (expect exactly one: tcp 80 80 from $ALB_SG):"
aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$APP_SG" \
  --query 'SecurityGroupRules[?IsEgress==`false`].[SecurityGroupRuleId,IpProtocol,FromPort,ToPort,ReferencedGroupInfo.GroupId,CidrIpv4]' \
  --output text
echo "4. Security groups in the VPC:"
aws ec2 describe-security-groups --filters "Name=vpc-id,Values=$VPC_ID" \
  --query 'SecurityGroups[].[GroupId,GroupName]' --output text
echo "5. Drift of $STACK (expect DETECTION_COMPLETE IN_SYNC):"
DRIFT_ID="$(aws cloudformation detect-stack-drift --stack-name "$STACK" --query StackDriftDetectionId --output text)"
for i in $(seq 60); do
  s="$(aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id "$DRIFT_ID" \
    --query DetectionStatus --output text)"
  case "$s" in DETECTION_IN_PROGRESS) sleep 5 ;; *) break ;; esac
done
aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id "$DRIFT_ID" \
  --query '[DetectionStatus,StackDriftStatus]' --output text
aws cloudformation describe-stack-resource-drifts --stack-name "$STACK" \
  --stack-resource-drift-status-filters MODIFIED DELETED \
  --query 'StackResourceDrifts[].[LogicalResourceId,StackResourceDriftStatus]' --output text
)
```

In item 4, expect the four groups of `infra/vpc.yaml` (`srca-prod-alb-sg`,
`srca-prod-app-sg`, `srca-prod-db-sg`, `srca-prod-cloudshell-sg`), the VPC's `default`
group, and `srca-prod-dbinit-endpoint-sg` only while `DB_INIT.md`'s endpoints stack
exists. A group whose name starts with `awseb` was created by Beanstalk.

If the environment is not green, read the logs (they stream to CloudWatch Logs):

```bash
source ~/srca-vars.sh
aws logs describe-log-groups --log-group-name-prefix "/aws/elasticbeanstalk/$EB_ENV" \
  --query 'logGroups[].logGroupName' --output text
aws logs tail "/aws/elasticbeanstalk/$EB_ENV/var/log/web.stdout.log" --since 30m
aws logs tail "/aws/elasticbeanstalk/$EB_ENV/var/log/eb-engine.log" --since 30m
```

| Symptom | Likely cause |
|---|---|
| `Missing required secrets in production: …` in `web.stdout.log` | A secret ARN in f.3 is wrong, or the instance role cannot read it (step (d) simulator). |
| `Invalid configuration:` and a variable name | A plain property has a value `src/config.js` rejects. |
| Green, but pages return 500 | Database not initialised (step (e)), or `srca_app`'s password does not match `srca/prod/db-app` (`DB_INIT.md`, `--sync-app-password`). |
| 502/503 from the load balancer | The app did not start; read `web.stdout.log` and `eb-engine.log`. |
| HTTPS times out | `alb-sg` missing port 443, or the 443 listener was not created (check `SSLCertificateArns` in f.3). |
| f.4 or the new environment fails with a message about security groups, inbound rules or the load balancer's group | Beanstalk's check for `DisableDefaultEC2SecurityGroup=true` (f.3 note). Run block 3 item 3: `app-sg` must allow tcp 80 from `alb-sg`. If it does and the message asks for a managed load balancer group, add the line `opt("aws:elbv2:loadbalancer"; "ManagedSecurityGroup"; $alb_sg),` after the `SecurityGroups` line in f.3 and paste f.3. If no environment exists, paste f.4 again; if one exists, apply the file with `update-environment --option-settings` (end of (k)). Then run block 3 again. |
| Block 3 item 1 lists a second, `awseb…` group on the load balancer | Beanstalk made a load balancer group of its own. Traffic still works: `alb-sg` is also attached and `app-sg` admits only `alb-sg`. To keep the four groups of spec 17.2, add `ManagedSecurityGroup` as in the row above, apply it with `update-environment`, and run block 3 again to see whether the extra group is gone. |
| Block 3 item 3 shows a second rule on `app-sg`, or item 5 shows `DRIFTED` | Beanstalk changed a group that the network stack owns (expected only with `ManagedSecurityGroup`). See "Repairing `app-sg`" below. |

**Repairing `app-sg`.** Remove any inbound rule that is not the stack's tcp 80 rule from
`alb-sg`, by the rule ID that block 3 item 3 printed. If the stack's own rule is
missing, put it back with the same description the template gives it (`aws
cloudformation deploy` does not restore it, because the template has not changed).
Then run block 3 again and expect `IN_SYNC`.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need APP_SG ALB_SG
read -rp "Rule ID to remove (sgr-..., Enter for none): " RULE
[ -z "$RULE" ] || aws ec2 revoke-security-group-ingress --group-id "$APP_SG" --security-group-rule-ids "$RULE"
read -rp "Put back the stack's tcp 80 rule from alb-sg? (yes/no): " ADD
if [ "$ADD" = yes ]; then
  jq -n --arg alb "$ALB_SG" \
    '[{IpProtocol: "tcp", FromPort: 80, ToPort: 80, UserIdGroupPairs: [{GroupId: $alb, Description: "HTTP from alb-sg only"}]}]' \
    > ~/srca-app-sg-rule.json
  aws ec2 authorize-security-group-ingress --group-id "$APP_SG" --ip-permissions "file://$HOME/srca-app-sg-rule.json" \
    --query 'SecurityGroupRules[].SecurityGroupRuleId' --output text
  rm -f ~/srca-app-sg-rule.json
fi
)
```

---

## (g2) SES

Spec 13: the app sends through Amazon SES v2 from `MAIL_FROM`, signed with the domain's
Easy DKIM keys and with the custom MAIL FROM domain `mail.solomonriseandcare.org`. The
identity was set up before this runbook. This step checks it, handles the sandbox, and
proves the instance role can send. Step (h) adds the DMARC record.

**The sandbox.** While `ProductionAccessEnabled` is `false`, SES delivers only to
verified addresses (and at most 200 messages a day). Every person who must receive
mail meanwhile needs a verified address: the owner and staff who are invited (Admin →
Team), the staff who get inquiry notifications, and anyone testing the contact form
(its auto-reply goes to the address typed in the form). Mail to any other address
fails. The app records the failure in `email_log` and logs `email: SES send failed`;
the request itself (the invite or the inquiry) is still saved. Addresses on `example.com`, `example.org` and
`example.net` are never sent at all (`src/services/email.js`).

**1. Status.**

```bash
(
set -euo pipefail
source ~/srca-vars.sh
echo "1. Account (Production false = sandbox; expect Sending true, Enforcement HEALTHY):"
aws sesv2 get-account \
  --query '{Production:ProductionAccessEnabled,Sending:SendingEnabled,Enforcement:EnforcementStatus,Review:Details.ReviewDetails.Status,Max24h:SendQuota.Max24HourSend}' \
  --output table
echo "2. Domain identity (expect Verified True, Dkim SUCCESS, Signing True, MailFromStatus SUCCESS):"
aws sesv2 get-email-identity --email-identity "$DOMAIN" \
  --query '{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status,Signing:DkimAttributes.SigningEnabled,MailFrom:MailFromAttributes.MailFromDomain,MailFromStatus:MailFromAttributes.MailFromDomainStatus,OnMxFailure:MailFromAttributes.BehaviorOnMxFailure}' \
  --output table
echo "3. All identities in ap-southeast-2:"
aws sesv2 list-email-identities \
  --query 'EmailIdentities[].[IdentityName,IdentityType,VerificationStatus,SendingEnabled]' --output text
)
```

`Review` shows the production access request (`PENDING`, `GRANTED`, `DENIED`). When it
is `GRANTED` and `Production` is `True`, the sandbox rules no longer apply; nothing in
the app or the environment changes.

**2. Verify a sandbox recipient** (repeat for each address; skip once production access
is granted). AWS emails the address a link, which must be opened within 24 hours.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
read -rp "Address to verify as a sandbox recipient: " ADDR
if aws sesv2 get-email-identity --email-identity "$ADDR" >/dev/null 2>&1; then
  echo "$ADDR is already an identity."
else
  aws sesv2 create-email-identity --email-identity "$ADDR" --query IdentityType --output text
  echo "AWS has emailed a verification link to $ADDR."
fi
echo "Verified for sending: $(aws sesv2 get-email-identity --email-identity "$ADDR" \
  --query VerifiedForSendingStatus --output text)"
)
```

Paste it again after the link is opened: it must print `Verified for sending: True`.
These address identities can stay after production access; never delete the domain
identity `solomonriseandcare.org`.

**3. The instance role** (the inline policy's `SendEmailFromTheDomain` statement,
[`iam/README.md`](iam/README.md)). Expect `allowed` for both actions with the domain's
From address, and `implicitDeny` for both with any other From address:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/${EC2_ROLE}"
IDENTITY_ARN="arn:aws:ses:${AWS_REGION}:${ACCOUNT_ID}:identity/${DOMAIN}"
for from in "hello@${DOMAIN}" "someone@example.com"; do
  echo "From $from:"
  aws iam simulate-principal-policy --policy-source-arn "$ROLE_ARN" \
    --action-names ses:SendEmail ses:SendRawEmail --resource-arns "$IDENTITY_ARN" \
    --context-entries "ContextKeyName=ses:FromAddress,ContextKeyValues=${from},ContextKeyType=string" \
    --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text
done
)
```

**4. A test message from CloudShell** (your administrator role, not the instance role),
to a verified address. It checks the domain's signing and MAIL FROM set-up:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
read -rp "Send a test message to (a verified address): " TO
jq -n --arg from "hello@${DOMAIN}" --arg to "$TO" '{
  FromEmailAddress: $from,
  Destination: {ToAddresses: [$to]},
  Content: {Simple: {Subject: {Data: "SRCA SES test"},
    Body: {Text: {Data: "Test message from AWS CloudShell, infra/README.md step (g2)."}}}}
}' > ~/srca-ses-test.json
aws sesv2 send-email --cli-input-json "file://$HOME/srca-ses-test.json" --query MessageId --output text
rm -f ~/srca-ses-test.json
)
```

In the received message's headers (Gmail: **Show original**), expect `SPF: PASS` for
`mail.solomonriseandcare.org`, `DKIM: PASS` for `solomonriseandcare.org`, and, once
step (h) has added the record, `DMARC: PASS`.

**5. A message sent by the app, through the instance role.** After the first admin
has signed in (step (j)), either invite a team member at a verified address (Admin →
Team), or submit the contact form on the site with a verified address (the inquiry
auto-reply goes to it while Settings → Auto-reply is on, and a notification goes to
staff). The message must arrive. Then
look for failures in the app's log; expect no lines:

```bash
source ~/srca-vars.sh
aws logs tail "/aws/elasticbeanstalk/$EB_ENV/var/log/web.stdout.log" --since 30m \
  --filter-pattern '"SES send failed"'
```

A failure line names the error. `MessageRejected` with "Email address is not
verified" means a sandbox recipient (block 2). `AccessDenied` or "not authorized"
means the instance role: re-run block 3, and see the sandbox note in
[`iam/README.md`](iam/README.md). A contact-form test leaves a real inquiry in the
database; mark it as spam or close it once the CRM screens exist (phase 6).

---

## (h) Cloudflare DNS

**Decision: DNS only (grey cloud) for the apex.** Reasons:

1. **Client addresses stay correct.** `src/app.js` trusts exactly two proxies (the ALB
   and nginx, `TRUST_PROXY_HOPS = 2`). Behind a Cloudflare proxy there would be three:
   `req.ip` would become a Cloudflare edge address, so every visitor behind the same
   edge would share one rate-limit bucket (5 inquiries an hour for everyone) and the
   stored IP hashes would be useless. Trusting three hops instead would let anyone
   who calls the public Beanstalk name directly forge their address.
2. **TLS ends only at AWS.** The ACM certificate on the ALB serves the site; no third
   party decrypts staff sessions, beneficiary data or photos.
3. **HSTS and the HTTP redirect come from the stack itself.** nginx redirects
   `http://` to `https://`, and the app sends `Strict-Transport-Security:
   max-age=31536000` because `PUBLIC_BASE_URL` is the custom domain. Cloudflare's
   HTTPS settings would only apply to proxied traffic.
4. **Cost.** Cloudflare caching would save nothing at this traffic level (well under
   the 100 GB a month of free data transfer out, `docs/COSTS.md`).

The cost of this choice: Cloudflare's DDoS protection does not front the ALB. AWS
Shield Standard, which is included with every ALB, still applies.

**Records** (Cloudflare dashboard → the `solomonriseandcare.org` zone → DNS → Records):

| Type | Name | Target | Proxy status |
|---|---|---|---|
| CNAME | `@` | The environment's address, `$EB_CNAME` (`srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com` for the environment built on 2026-12-01; `srca_show` prints it) | DNS only |
| CNAME | `www` | see below | see below |
| TXT | `_dmarc` | `v=DMARC1; p=none;` | (TXT records are never proxied) |

**State on 2026-12-01.** The apex and `www` still serve the placeholder Worker
`srca-placeholder`; the app answers only at `preview-rl9vjv.solomonriseandcare.org`, a
DNS-only CNAME to `$EB_CNAME` (`../docs/infrastructure.md`). Switching the apex is part
of the launch checklist in [`../docs/RUNBOOK.md`](../docs/RUNBOOK.md): detach the
Worker from the apex and `www` first. The DMARC record already exists, with reports
going to `admin@`: `v=DMARC1; p=none; rua=mailto:admin@solomonriseandcare.org`. Keep it;
do not add a second one.

**DMARC** (spec 13: "starting with `p=none`"). `p=none` asks receivers to report and
never to reject, so it cannot stop SRCA's mail while the set-up is new. If SRCA has a
mailbox for reports, add it: `v=DMARC1; p=none; rua=mailto:dmarc@solomonriseandcare.org`
(that address must exist). Once reports show SES mail passing for a few weeks, SRCA can
move to `p=quarantine`. DMARC passes when DKIM passes for `solomonriseandcare.org`, or
SPF passes for `mail.solomonriseandcare.org`, which is a subdomain of the From domain.

Cloudflare answers a CNAME at the zone apex with the target's addresses (CNAME
flattening), so the apex follows the ALB when its addresses change.

**`www`.** Step f.2 shows whether the certificate also covers
`www.solomonriseandcare.org`.

- Recommended either way: make `www` a **Proxied** CNAME (target
  `solomonriseandcare.org`) and add a Cloudflare redirect rule: hostname equals
  `www.solomonriseandcare.org` → 301 to `https://solomonriseandcare.org` with the same
  path and query string. Cloudflare's own edge certificate covers `www` and the
  request never reaches AWS, so it does not matter whether the ACM certificate lists
  `www`. One canonical host keeps sign-in cookies and links in one place.
- Only if the ACM certificate lists `www` may `www` instead be a DNS-only CNAME to the
  Beanstalk name. The app would then answer on both names without redirecting.
- If the certificate lacks `www` and `www` is DNS only, browsers get a certificate
  error on `https://www…`.

Leave the ACM validation CNAME (`_….solomonriseandcare.org`) and the SES DKIM and
MAIL FROM records in place and DNS only: ACM renews the certificate and SES signs mail
through them.

**Verify** (from CloudShell, a few minutes after saving the records):

```bash
getent ahostsv4 solomonriseandcare.org | head -n 3
curl -sS -o /dev/null -w '%{http_code} -> %{redirect_url}\n' http://solomonriseandcare.org/
curl -sS https://solomonriseandcare.org/api/health; echo
curl -sSI https://solomonriseandcare.org/ | grep -i '^strict-transport-security'
curl -sS -o /dev/null -w '%{http_code} -> %{redirect_url}\n' https://www.solomonriseandcare.org/
BASE_URL=https://solomonriseandcare.org node ~/srca/scripts/smoke.mjs
```

Expect `301 -> https://solomonriseandcare.org/`, `{"ok":true,…}`, an HSTS header, a
301 from `www`, and every smoke check passing.

Then the mail records, through Cloudflare's DNS-over-HTTPS service (CloudShell has no
`dig`):

```bash
(
set -euo pipefail
source ~/srca-vars.sh
doh() { curl -sS -H 'accept: application/dns-json' \
  "https://cloudflare-dns.com/dns-query?name=$1&type=$2" | jq -r --arg n "$1 $2" '"\($n): " + ([.Answer[]?.data] | join(" | "))'; }
doh "_dmarc.$DOMAIN" TXT            # expect "v=DMARC1; p=none;..."
doh "mail.$DOMAIN" TXT              # expect "v=spf1 include:amazonses.com ~all"
doh "mail.$DOMAIN" MX               # expect 10 feedback-smtp.ap-southeast-2.amazonses.com.
for t in $(aws sesv2 get-email-identity --email-identity "$DOMAIN" --query 'DkimAttributes.Tokens' --output text); do
  doh "$t._domainkey.$DOMAIN" CNAME # expect <token>.dkim.amazonses.com.
done
)
```

Each line must show a value. An empty value means the record is missing or misspelled
in Cloudflare. After the DMARC record appears, send block 4 of step (g2) again and
expect `DMARC: PASS`. After the first admin signs in (step
(j)), open `https://solomonriseandcare.org/api/health/deep`: `client.ip` must be the
admin's own public address (not a `10.42.x.x` address) and `client.protocol` must be
`https`. That confirms the proxy setting.

---

## (i) Saved configuration and IS 404 outputs

The IS 404 PDF needs the saved configuration in full (spec 17.6: "save the
environment's configuration with `eb config save`") and the VPC and subnet details
(spec 20; the two commands are also in [`../docs/RUNBOOK.md`](../docs/RUNBOOK.md)).
Everything goes into `~/srca-evidence`, then into one zip. None of these files contains
a secret value: environment secrets appear as ARNs.

### i.1 Saved configuration (`eb config save`)

The EB CLI is preinstalled in CloudShell. `eb config save` writes
`.elasticbeanstalk/saved_configs/<name>.cfg.yml` and also stores the saved
configuration in Beanstalk. It holds the settings applied directly to the environment
(f.3), not the ones in `.ebextensions`, so the block copies
`.ebextensions/01-options.config` beside it for the PDF. `--platform` makes `eb init`
run without questions; it reuses the existing application.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need EB_ENV_ID
mkdir -p ~/srca-evidence/eb && cd ~/srca-evidence/eb
CFG="srca-prod-saved-$(date -u +%Y%m%d-%H%M)"
eb --version
eb init "$APP_NAME" --region "$AWS_REGION" --platform "Node.js 24 running on 64bit Amazon Linux 2023"
eb config save "$EB_ENV" --cfg "$CFG"
cp ".elasticbeanstalk/saved_configs/$CFG.cfg.yml" ~/srca-evidence/
cp ~/srca/.ebextensions/01-options.config ~/srca-evidence/ebextensions-01-options.config
ls -l ~/srca-evidence
)
```

**If `eb` fails** (not installed, or it cannot use the CloudShell credentials), save
the configuration with the AWS CLI instead, then go on with i.2.
`create-configuration-template` is the API call behind a saved configuration; its
output is a list of `{Namespace, OptionName, Value}` rather than the `.cfg.yml` layout.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need EB_ENV_ID
mkdir -p ~/srca-evidence && cd ~/srca-evidence
T="srca-prod-saved-$(date -u +%Y%m%d-%H%M)"
aws elasticbeanstalk create-configuration-template --application-name "$APP_NAME" \
  --template-name "$T" --environment-id "$EB_ENV_ID" \
  --description "Saved configuration of srca-prod" --query TemplateName --output text
aws elasticbeanstalk describe-configuration-settings --application-name "$APP_NAME" \
  --template-name "$T" --output yaml > "$T.yaml"
cp ~/srca/.ebextensions/01-options.config ~/srca-evidence/ebextensions-01-options.config
)
```

### i.2 Effective configuration, network details and the zip

`eb-environment-config.yaml` is the environment's full effective configuration
(`.ebextensions` included). The two `aws ec2` commands under the comment are the ones
spec 20 gives, unchanged.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need VPC_ID
mkdir -p ~/srca-evidence && cd ~/srca-evidence
aws elasticbeanstalk describe-configuration-settings --application-name "$APP_NAME" \
  --environment-name "$EB_ENV" --output yaml > eb-environment-config.yaml

# The exact commands the IS 404 PDF requires (spec 20):
aws ec2 describe-subnets   --filters "Name=vpc-id,Values=$VPC_ID"   --query "Subnets[*].{Name:Tags[?Key=='Name']|[0].Value,SubnetId:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,State:State}"   --output table | tee subnets.txt

aws ec2 describe-vpcs \
  --vpc-ids "$VPC_ID" \
  --query 'Vpcs[0].{VpcId:VpcId,IsDefault:IsDefault,PrimaryIPv4:CidrBlock,AssociatedIPv4CIDRs:CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock}' \
  --output json | tee vpc.json

aws ec2 describe-security-groups --filters "Name=vpc-id,Values=$VPC_ID" --output json > security-groups.json
aws ec2 describe-security-groups --filters "Name=vpc-id,Values=$VPC_ID" \
  --query 'SecurityGroups[].[GroupName,GroupId,Description]' --output table | tee security-groups.txt
grep -c environmentsecrets eb-environment-config.yaml || true
cd ~ && rm -f srca-evidence.zip && zip -qr srca-evidence.zip srca-evidence -x 'srca-evidence/eb/*' \
  && unzip -l srca-evidence.zip
)
```

Download `/home/cloudshell-user/srca-evidence.zip` with **Actions → Download file**.
For the PDF, paste the saved configuration (`srca-prod-saved-<date>.cfg.yml`, or the
`.yaml` from the fallback) in full, with `ebextensions-01-options.config` beside it.

---

## (j) First admin (`npm run create-admin`)

`scripts/create-admin.mjs` creates an invite for an admin and prints a one-time link
(valid 7 days) to the terminal. Nothing is emailed. The person who opens the link sets
their own name, password and MFA. Send the link to the owner privately.

**What it needs.**

- **A network path to RDS.** Port 5432 is open only to `app-sg` and `cloudshell-sg`,
  so it must run in a CloudShell VPC environment (as in `DB_INIT.md`) or on a
  Beanstalk instance.
- **The app's code and production dependencies.** It imports `src/config.js`,
  `src/db.js` and `src/services/users.js`, which load `knex`, `pg`, `bcryptjs`,
  `otplib`, `qrcode`, `zod`, `pino`, `sanitize-html` and `express` (traced from the
  imports). The db-init bundle from `DB_INIT.md` carries `pg` only, so create-admin
  **cannot run from that bundle as is**. It needs `package.json`, `src/`,
  `scripts/create-admin.mjs`, `certs/rds-global-bundle.pem` and
  `npm ci --omit=dev` output. None of these packages has native code.
- **Environment:** `DB_HOST`, `DB_PORT=5432`, `DB_NAME=srca`, `DB_USERNAME=srca_app`,
  `DB_PASSWORD` (from `srca/prod/db-app`), `DB_SSL=true`,
  `PUBLIC_BASE_URL=https://solomonriseandcare.org` (the link is built from it).
- **Leave `NODE_ENV` unset.** With `NODE_ENV=production`, `src/config.js` also demands
  `SESSION_SECRET`, `MFA_ENC_KEY` and `IP_HASH_SALT`, and create-admin uses none of
  them: it writes an invite and an audit row, with no cookie, no MFA secret and no
  request IP. Without it, config.js prints a warning about temporary random values for
  those three; that is expected and harmless here.

### Option 1: CloudShell VPC environment

This reuses what `DB_INIT.md` sets up: the VPC environment `srca-dbinit`, the bucket
`srca-prod-dbinit-366622680836` (the S3 gateway endpoint allows downloads from it
only), the Secrets Manager endpoint, and the settings file `db-init.env` in that
bucket (`DB_HOST`, `DB_PORT`, `DB_NAME`, `AWS_REGION` and
`AWS_ENDPOINT_URL_SECRETS_MANAGER`; no secrets). Run it after `DB_INIT.md` step 6 and
before its step 7. If step 7 has already run, repeat `DB_INIT.md` steps 2 to 4 first.

In the **regular** CloudShell tab, build the bundle and copy it to that bucket:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
BUCKET="srca-prod-dbinit-${ACCOUNT_ID}"
rm -rf ~/srca-admin && mkdir -p ~/srca-admin && cd ~/srca-admin
unzip -q ~/srca-web.zip package.json package-lock.json 'src/*' scripts/create-admin.mjs certs/rds-global-bundle.pem
node --version
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
rm -f ~/srca-admin.zip && zip -qr ~/srca-admin.zip . && ls -lh ~/srca-admin.zip
aws s3 cp ~/srca-admin.zip "s3://${BUCKET}/srca-admin.zip" --only-show-errors
)
```

`npm ci` warns if CloudShell's Node.js is not version 24 (`package.json` says
`>=24 <25`); the warning does not stop it.

In the **VPC environment's** tab:

```bash
(
set -euo pipefail
read -rp "Email of the first admin: " ADMIN_EMAIL
cd ~
aws s3 cp --region ap-southeast-2 s3://srca-prod-dbinit-366622680836/srca-admin.zip . --only-show-errors
aws s3 cp --region ap-southeast-2 s3://srca-prod-dbinit-366622680836/db-init.env . --only-show-errors
rm -rf srca-admin && mkdir srca-admin && cd srca-admin && unzip -q ../srca-admin.zip
set -a; . ../db-init.env; set +a
DB_PASSWORD="$(aws secretsmanager get-secret-value --secret-id srca/prod/db-app \
  --query SecretString --output text | jq -r .password)"
export DB_PASSWORD DB_USERNAME=srca_app DB_SSL=true PUBLIC_BASE_URL=https://solomonriseandcare.org
node scripts/create-admin.mjs --email "$ADMIN_EMAIL"
)
rm -rf ~/srca-admin ~/srca-admin.zip
```

Then, in the regular tab, remove the bundle from the bucket
(`aws s3 rm s3://srca-prod-dbinit-366622680836/srca-admin.zip`) or let `DB_INIT.md`
step 7 delete the whole bucket. If the Secrets Manager endpoint was not created
(`DB_INIT.md`, "Fallback"), replace the `DB_PASSWORD=…` line with
`read -rsp "srca_app password: " DB_PASSWORD; echo` and paste the value from the
Secrets Manager console (`srca/prod/db-app` → Retrieve secret value).

### Option 2: Session Manager on a Beanstalk instance

The instance already has Node.js 24, the installed app in `/var/app/current`, a path
to RDS through `app-sg`, and permission to read `srca/prod/db-app`. It needs Session
Manager access, which the least-privilege role does not have, so grant it only for the
duration:

1. `aws iam attach-role-policy --role-name srca-eb-ec2-role --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore`
2. Wait until the instance appears in `aws ssm describe-instance-information --query 'InstanceInformationList[].InstanceId'`.
   If it does not within about 10 minutes, terminate the instance in the EC2 console;
   Auto Scaling replaces it and the new one registers at boot.
3. EC2 console → the instance → **Connect** → **Session Manager** → **Connect**, then:

   ```bash
   sudo -i
   cd /var/app/current
   G=/opt/elasticbeanstalk/bin/get-config
   export DB_HOST="$($G environment -k DB_HOST)" DB_PORT=5432 DB_NAME=srca DB_USERNAME=srca_app DB_SSL=true
   export PUBLIC_BASE_URL="$($G environment -k PUBLIC_BASE_URL)"
   export DB_PASSWORD="$(aws secretsmanager get-secret-value --region ap-southeast-2 --secret-id srca/prod/db-app \
     --query SecretString --output text | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).password))')"
   node scripts/create-admin.mjs --email owner@example.org
   unset DB_PASSWORD; exit
   ```

   (`get-config` cannot read environment secrets, hence the Secrets Manager call.)
4. `aws iam detach-role-policy --role-name srca-eb-ec2-role --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore`

Not verified: that the Beanstalk AL2023 image has the SSM Agent and the AWS CLI
preinstalled (both are in the standard AL2023 AMI).

---

## (j2) SRCA's own text and photos (`npm run content:client`)

`scripts/load-client-content.mjs` publishes the text SRCA sent on 2026-12-01 (kept in
`scripts/client-content/content.js`; About's mission and history are edited for one
voice) as new versions of the website's blocks, and loads SRCA's photos into Photos &
files as approved website images. It adds no one to Board and leadership: the founders
have their own section on About, whose cards and photos come with the site
(`public/img/about`), not from this script. Everything goes through the app's own
services, so each change appears in "See earlier versions" and in Activity history
as "Command line (client content)". What it changes and what it leaves out is in
`docs/ADMIN_GUIDE.md` ("SRCA's text and photos from its content pack") and
`docs/DECISIONS.md` §46 and §48.

- It prints a dry run by default and changes nothing; `--apply` makes the changes.
  Running it again changes nothing that is already in place, never brings back a photo
  staff deleted from the library, and never replaces text someone published in the
  editor since the last run (a Restore included): it reports that block as "edited"
  and leaves it. `--overwrite-edits` replaces such text when that is really wanted.
  `--photos-only` loads photos without looking at the text.
- **Run it after (g):** the blocks exist once the app has started against the
  database. It refuses to run, and changes nothing, if they are missing.
- **The photos never enter git.** They come from `--content-dir`: the folder that holds
  `photos/photos.json`, the JPEGs and `photos/thumbs/` (the team's
  `team-inputs/client-materials`). `--text-only` publishes the text without them.
- **Same needs as create-admin (j):** a network path to RDS, the app code with
  production dependencies, the `DB_*` variables, `NODE_ENV` unset. It needs
  `package.json`, `package-lock.json`, `src/`, `public/js/admin/settings.js` (the
  colour check publishing imports), `scripts/load-client-content.mjs`,
  `scripts/client-content/` and `certs/rds-global-bundle.pem`; this list was checked
  by running the script from a folder holding only these files. `PUBLIC_BASE_URL` is
  not used.

**Locally** (against `DB_NAME` from `.env`; start the app once first so the blocks exist):

```bash
npm run content:client                    # dry run: read what it would change
npm run content:client -- --apply
npm run content:client -- --apply --content-dir /path/to/client-materials
```

**Production, from the CloudShell VPC environment** (as in (j) Option 1: the
environment `srca-dbinit`, the bucket and the Secrets Manager endpoint from
`DB_INIT.md` steps 2 to 4; repeat those steps first if `DB_INIT.md` step 7 already
removed them).

1. On the developer machine, zip only the files the loader reads: `photos.json` and the
   28 photos marked for the website with their thumbnails. The others (children's play
   photos, the founders' group photos, internal snapshots, the duplicate and the cropped
   founders' portrait, which About does not use: its founder photos come with the site)
   never leave the machine. The photos show identifiable people,
   children among them, so the zip stays off shared drives and chat:

   ```bash
   (
   set -euo pipefail
   REPO="<path to>/srca-web"                          # this repository, on the release
   CONTENT="<path to>/team-inputs/client-materials"
   node "$REPO/scripts/load-client-content.mjs" --list-files --content-dir "$CONTENT" > ~/srca-client-files.txt
   rm -f ~/srca-client-photos.zip
   cd "$CONTENT" && zip -q ~/srca-client-photos.zip -@ < ~/srca-client-files.txt
   unzip -l ~/srca-client-photos.zip | tail -1          # 57 files
   rm ~/srca-client-files.txt
   )
   ```

   `--list-files` needs no database and stops with an error if a photo it would load is
   missing from the folder.

2. In the **regular** CloudShell tab, **Actions → Upload file** → `srca-client-photos.zip`,
   then build the bundle and copy it to the bucket. It is the app zip from step 0
   (`~/srca-web.zip`, built from the release being deployed, which must include
   `scripts/load-client-content.mjs`) plus the photos:

   ```bash
   (
   set -euo pipefail
   source ~/srca-vars.sh
   BUCKET="srca-prod-dbinit-${ACCOUNT_ID}"
   rm -rf ~/srca-content && mkdir -p ~/srca-content/client-materials && cd ~/srca-content
   unzip -q ~/srca-web.zip package.json package-lock.json 'src/*' public/js/admin/settings.js \
     scripts/load-client-content.mjs 'scripts/client-content/*' \
     scripts/load-srca-projects.mjs 'scripts/srca-projects/*' certs/rds-global-bundle.pem
   unzip -q ~/srca-client-photos.zip -d client-materials
   test -f client-materials/photos/photos.json
   npm ci --omit=dev --ignore-scripts --no-audit --no-fund
   rm -f ~/srca-content.zip && zip -qr ~/srca-content.zip . && ls -lh ~/srca-content.zip
   aws s3 cp ~/srca-content.zip "s3://${BUCKET}/srca-content.zip" --only-show-errors
   rm -rf ~/srca-content ~/srca-client-photos.zip
   )
   ```

3. In the **VPC environment's** tab, the dry run first. Read it. On a first run it lists
   eight blocks as `publish` (each with its text now and its new text), then the line
   `Board and leadership members (about.board.members): none, the founders are on About › Our founders`,
   28 photos as `add` and 14 as `skip` (the founders' portrait among them), and ends
   with the line "Would publish 8 block(s), add 0 and publish 0 list item(s), and load
   28 photo(s). 0 already done, 0 block(s) left alone, 14 photo(s) skipped." Anything
   marked `edited`, `conflict` or `error` is explained after step 5:

   ```bash
   (
   set -euo pipefail
   cd ~
   aws s3 cp --region ap-southeast-2 s3://srca-prod-dbinit-366622680836/srca-content.zip . --only-show-errors
   aws s3 cp --region ap-southeast-2 s3://srca-prod-dbinit-366622680836/db-init.env . --only-show-errors
   rm -rf srca-content && mkdir srca-content && cd srca-content && unzip -q ../srca-content.zip
   )
   cd ~/srca-content
   set -a; . ../db-init.env; set +a
   DB_PASSWORD="$(aws secretsmanager get-secret-value --secret-id srca/prod/db-app \
     --query SecretString --output text | jq -r .password)"
   export DB_PASSWORD DB_USERNAME=srca_app DB_SSL=true
   node scripts/load-client-content.mjs --content-dir client-materials
   ```

   config.js warns about temporary values for `SESSION_SECRET`, `MFA_ENC_KEY` and
   `IP_HASH_SALT`; as with create-admin, that is expected (the script uses none of them).

4. If the plan is right, in the same tab:

   ```bash
   node scripts/load-client-content.mjs --content-dir client-materials --apply
   ```

   Then SRCA's programmes and figures (`scripts/load-srca-projects.mjs`, DECISIONS §47),
   from the same bundle and tab: the dry run, read it, then `--apply`. `--as` names the
   admin recorded as making the changes; it can be left out when exactly one admin
   account is active. It also turns "Show example data" off.

   ```bash
   node scripts/load-srca-projects.mjs --content-dir client-materials --as admin@solomonriseandcare.org
   node scripts/load-srca-projects.mjs --content-dir client-materials --as admin@solomonriseandcare.org --apply
   unset DB_PASSWORD; cd ~ && rm -rf ~/srca-content ~/srca-content.zip
   ```

   Visitors see the new text within 30 seconds (each instance's content cache).
5. In the regular tab, remove the bundle from the bucket:
   `aws s3 rm s3://srca-prod-dbinit-366622680836/srca-content.zip` (or let
   `DB_INIT.md` step 7 delete the whole bucket).

Exit status 1 means something was left for a person, and the output names each one:

- **conflict:** a block with unpublished changes in the editor. Publish or discard them,
  then run it again. Never overwritten, even with `--overwrite-edits`.
- **edited:** someone published other text in that block since (an edit or a Restore).
  It is left as it is. Only if SRCA's text should replace it, run again with
  `--overwrite-edits`.
- **error** on a photo: it fails the library's checks (file type, metadata, size,
  thumbnail, or a `photos.json` field such as a caption over 500 characters). Nothing
  was changed; fix the content folder and run it again.

If the run stops with "changed in the editor while
this was running", someone saved a planned block between the plan and the writes;
nothing was changed, so run it again.

---

## (k) Redeploys and rollback

0. **If the release adds a file to `db/migrations/`, apply it first**, before the new
   version is deployed: [`DB_INIT.md`](DB_INIT.md), "Applying a migration"
   (`node scripts/db-init.mjs --migrate db/migrations/<file>.sql` from the db-init
   bundle of the same commit). Apply every file in `db/migrations/` that `node scripts/db-init.mjs --check`
   does not list yet, in name order. The 2026-12-01 releases added two:
   `2026-12-01-after-4af5c83.sql` (the release that merged PRs #3 and #4) and
   `2026-12-01-individual-donor-label.sql` (the Contact and Get involved release). Both
   were applied to production on 2026-12-01, and so was phase 9's
   `2026-12-01-p9-view-grants.sql` (every view read-only for `srca_app`; it removed the
   two leftover view grants). The admin decluttering release (DECISIONS §62, PR #8)
   adds a fourth, `2026-12-01-website-image-framing.sql` (four nullable columns for
   image framing), which production still needs: apply it before deploying that
   release or any later one. The admin and field app redesign adds three more, applied
   in this order: `2026-12-02-admin-field-redesign.sql` (after the image framing file
   and before deploying the redesign), then `2026-12-03-users-last-seen-updated-at.sql`
   (right after it, before or after the deploy: a last-active write no longer moves
   `users.updated_at`; it refuses to run without the redesign's `users.last_seen_at`),
   and `2026-12-02-team-inbox.sql` only once the contact@solomonriseandcare.org mailbox
   exists (see the redesign release below). This is the one place where name order is
   not the order to apply: the team inbox file waits on the mailbox, and the 2026-12-03
   file does not wait for it.
1. On the developer machine: `npm run zip` on the commit being released.
2. In CloudShell: **Actions → Upload file** → `dist/srca-web.zip` (it replaces
   `~/srca-web.zip`), then refresh the unpacked copy and register a new version:

   ```bash
   rm -rf ~/srca && mkdir -p ~/srca && unzip -q ~/srca-web.zip -d ~/srca
   ```

   Then paste block **f.1** again. It writes the new label to `~/srca-version`.
3. Deploy it:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
VERSION="$(cat ~/srca-version)"
aws elasticbeanstalk update-environment --environment-name "$EB_ENV" --version-label "$VERSION" \
  --query '[Status,VersionLabel]' --output text
for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
aws elasticbeanstalk describe-environments --environment-names "$EB_ENV" --no-include-deleted \
  --query 'Environments[0].{Status:Status,Health:Health,Version:VersionLabel}' --output table
BASE_URL="https://$DOMAIN" node ~/srca/scripts/smoke.mjs
)
```

Until launch, `https://$DOMAIN` is the placeholder, so the smoke test at the end of
that block does not reach the app. Run it again against the preview address:
`BASE_URL=https://preview-rl9vjv.solomonriseandcare.org node ~/srca/scripts/smoke.mjs`,
then the rest of the post-deploy check in `../docs/RUNBOOK.md`.

Deployments use `RollingWithAdditionalBatch` with batches of one
(`.ebextensions/01-options.config`): a new instance starts first, so the site stays up
while the environment runs a single instance. Plain `Rolling`, the literal value for
spec 17.6's "rolling deployment policy", would take the only instance out of service
for each deploy; the choice is recorded in `docs/DECISIONS.md` §42.

**Rollback** to an earlier version (the bundles stay in S3):

```bash
(
set -euo pipefail
source ~/srca-vars.sh
aws elasticbeanstalk describe-application-versions --application-name "$APP_NAME" --max-items 10 \
  --query 'ApplicationVersions[].[VersionLabel,DateCreated,Status]' --output table
read -rp "Version label to roll back to: " VERSION
aws elasticbeanstalk update-environment --environment-name "$EB_ENV" --version-label "$VERSION" \
  --query '[Status,VersionLabel]' --output text
for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
)
```

An application rollback does not need a database change, because migrations follow
the backward-compatibility rule in [`DB_INIT.md`](DB_INIT.md) ("Writing the next
migration"): they only add what the newer code uses (columns with a default or that
may be empty, relaxed NOT NULL), so the older version runs on the migrated database. A
migration that cannot follow the rule says so in its header, and rolling back past it
needs the snapshot taken before it. Undoing a migration itself means restoring
the snapshot taken before it (`DB_INIT.md`, "Applying a migration", and step (n)), which
also loses everything written since.

**The admin and field app redesign release** (DECISIONS §64 to §91). In this order:

1. Snapshot the database, then apply `2026-12-02-admin-field-redesign.sql` and then
   `2026-12-03-users-last-seen-updated-at.sql` with `db-init --migrate` (step 0 above;
   [`DB_INIT.md`](DB_INIT.md)). The release that is live keeps working on the migrated
   database. Leave `2026-12-02-team-inbox.sql` for step 6, even though
   `db-init --check` lists it as pending.
2. Change three environment properties (the sender, its Reply-To and the staff time
   zone; Beanstalk restarts the app servers):

   ```bash
   (
   set -euo pipefail
   source ~/srca-vars.sh
   jq -n '[
     {Namespace: "aws:elasticbeanstalk:application:environment", OptionName: "MAIL_FROM", Value: "contact@solomonriseandcare.org"},
     {Namespace: "aws:elasticbeanstalk:application:environment", OptionName: "MAIL_REPLY_TO", Value: "contact@solomonriseandcare.org"},
     {Namespace: "aws:elasticbeanstalk:application:environment", OptionName: "STAFF_TZ", Value: "Pacific/Guadalcanal"}
   ]' > ~/srca-redesign-options.json
   aws elasticbeanstalk update-environment --environment-name "$EB_ENV" \
     --option-settings "file://$HOME/srca-redesign-options.json" --query Status --output text
   for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
   rm -f ~/srca-redesign-options.json
   )
   ```

   Hold the `MAIL_FROM` and `MAIL_REPLY_TO` lines until Julian confirms the contact@
   mailbox exists in Google Workspace; the SES domain identity and the instance role's
   `ses:FromAddress` condition already cover the address.
3. Deploy the release (steps 1 to 3 above). The new app refuses to start if step 1 was
   missed. After its first boot, run the partners check query in the migration's
   header (About's partners and Donate's Give online link are copied into the website
   at that boot).
4. Julian applies (d2) (Cost Explorer), whenever convenient.
5. **The satellite map**, once Julian has created the key (ArcGIS Location Platform, his
   sign-in; the imagery basemap privilege only, referrers the production and test
   addresses, a usage alert, no payment method). The value is a URL template with the
   key, such as
   `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=…`.
   It is never printed:

   ```bash
   (
   set -euo pipefail
   source ~/srca-vars.sh
   srca_need APP_SECRET_ARN
   read -rsp "Satellite tile URL with its key (not shown): " TILES; echo
   umask 077; tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
   aws secretsmanager get-secret-value --secret-id srca/prod/app --query SecretString --output text \
     | TILES="$TILES" jq '.map_tiles_url = env.TILES' > "$tmp"
   aws secretsmanager put-secret-value --secret-id srca/prod/app --secret-string "file://$tmp" \
     --query VersionId --output text
   aws elasticbeanstalk update-environment --environment-name "$EB_ENV" \
     --option-settings "Namespace=aws:elasticbeanstalk:application:environmentsecrets,OptionName=MAP_TILES_URL,Value=${APP_SECRET_ARN}:map_tiles_url" \
     --query Status --output text
   for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
   )
   ```

   The key must be in the secret before the option points at it. Field phones get the
   map with the next field app version (`APP_VERSION`), because their cached app keeps
   its content security policy. Until then, and without the key, the field app and the
   admin show the simple island map.
6. Once Julian confirms the contact@ mailbox receives mail: apply
   `2026-12-02-team-inbox.sql` with `db-init --migrate` (it sets the team inbox only if
   none is set).

**Changing an option.** An option set in f.3 overrides `.ebextensions` for good;
editing `.ebextensions` will not change it. Change it on the environment instead, for
example `aws elasticbeanstalk update-environment --environment-name srca-prod
--option-settings Namespace=aws:autoscaling:asg,OptionName=MaxSize,Value=3`. To hand
an option back to `.ebextensions`, remove it with `--options-to-remove`. After editing
f.3 (for example a new secret ARN), paste f.3 again and run
`aws elasticbeanstalk update-environment --environment-name srca-prod --option-settings file://$HOME/srca-eb-options.json`.

---

## (l) Rotating secrets

Beanstalk copies secret values into the environment **only when an instance boots, on
`update-environment` and on `restart-app-server`**. After any change in Secrets
Manager, restart the app servers, or a new instance started by Auto Scaling would run
with the new value while the old one keeps the old value. The blocks below end with
the restart.

What each change does:

| Secret | Effect of a new value |
|---|---|
| `SESSION_SECRET` | Signs everyone out, staff and field phones. Anything queued on a phone waits until that person signs in again. |
| `MFA_ENC_KEY` | **Do not rotate unless it leaked.** Every stored TOTP secret is encrypted with it; after a change nobody can finish signing in until an admin resets their MFA, and the last admin needs `create-admin` (step (j)). |
| `IP_HASH_SALT` | New IP hashes no longer match old ones (repeat-submitter and spam checks start over). |
| `srca/prod/db-app` password | Must change in Postgres too (below). |
| RDS master secret | RDS rotates it every 7 days by itself. The app does not use it; nothing to restart. Rotate now with `aws rds modify-db-instance --db-instance-identifier srca-prod-db --rotate-master-user-password --apply-immediately`. |

**One key of `srca/prod/app`** (here `SESSION_SECRET`; for `IP_HASH_SALT` change the
key name; the new value is never printed):

```bash
(
set -euo pipefail
source ~/srca-vars.sh
umask 077; tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
aws secretsmanager get-secret-value --secret-id srca/prod/app --query SecretString --output text \
  | NEW="$(openssl rand -base64 48)" jq '.SESSION_SECRET = env.NEW' > "$tmp"
aws secretsmanager put-secret-value --secret-id srca/prod/app --secret-string "file://$tmp" \
  --query VersionId --output text
aws elasticbeanstalk restart-app-server --environment-name "$EB_ENV"
for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
)
```

**The `srca_app` password.** Postgres holds one password per role, so between steps 2
and 3 new database connections from the running app fail (pooled connections keep
working). Do it at a quiet hour and run the three steps back to back.

1. New value in Secrets Manager (default CloudShell environment):

   ```bash
   (
   set -euo pipefail
   umask 077; tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
   aws secretsmanager get-random-password --password-length 40 --exclude-punctuation \
       --require-each-included-type --query RandomPassword --output text \
     | jq -R '{username: "srca_app", password: .}' > "$tmp"
   aws secretsmanager put-secret-value --secret-id srca/prod/db-app --secret-string "file://$tmp" \
     --query VersionId --output text
   )
   ```

2. Set it in Postgres: repeat `DB_INIT.md` steps 2 to 5, run
   `node scripts/db-init.mjs --sync-app-password` in the VPC environment, then do
   `DB_INIT.md` step 7. (Steps 2 to 5 take a few minutes, so prepare them before
   step 1 and keep the gap between steps 1 and 3 short.)
3. Restart: `aws elasticbeanstalk restart-app-server --environment-name srca-prod`, then
   `aws elasticbeanstalk wait environment-updated --environment-names srca-prod`.

If a secret is ever deleted and created again, its ARN suffix changes: paste f.3 again
and apply it with `update-environment --option-settings` (end of (k)). The instance
role's policy matches any suffix and needs no change.

---

## (m) Teardown

This deletes production. RDS deletion protection must be turned off first; the block
does that and keeps a final snapshot. Run the parts in this order; each part tolerates
things that are already gone.

1. **CloudShell VPC environments** (`srca-dbinit` and any other). In each one's tab,
   choose **Actions > Delete**. Their network interfaces sit in the private subnets and
   would block the network stack's deletion.
2. **Beanstalk, RDS, secrets, IAM and the network** (regular CloudShell tab). The block
   also deletes `DB_INIT.md`'s endpoints stack and bucket if they still exist: the
   stack imports the network stack's exports, and CloudFormation will not delete a
   stack whose exports are in use.

```bash
(
set -uo pipefail
source ~/srca-vars.sh
read -rp "Type DELETE to tear down srca-prod in $ACCOUNT_ID: " answer
[ "$answer" = DELETE ] || { echo "Stopped."; exit 1; }

echo "--- Beanstalk"
aws elasticbeanstalk terminate-environment --environment-name "$EB_ENV" --query Status --output text \
  && aws elasticbeanstalk wait environment-terminated --environment-names "$EB_ENV"
aws elasticbeanstalk delete-application --application-name "$APP_NAME" --terminate-env-by-force
aws s3 rm "s3://$EB_BUCKET/$APP_NAME/" --recursive --only-show-errors

echo "--- RDS (deletion protection off, final snapshot kept)"
aws rds modify-db-instance --db-instance-identifier "$DB_ID" --no-deletion-protection --apply-immediately \
  --query 'DBInstance.DeletionProtection' --output text \
  && aws rds wait db-instance-available --db-instance-identifier "$DB_ID"
aws rds delete-db-instance --db-instance-identifier "$DB_ID" \
  --final-db-snapshot-identifier "srca-prod-db-final-$(date -u +%Y%m%d-%H%M)" \
  --query 'DBInstance.DBInstanceStatus' --output text \
  && aws rds wait db-instance-deleted --db-instance-identifier "$DB_ID"
# A restore-test instance left from step (n) would block the network stack's deletion.
if aws rds describe-db-instances --db-instance-identifier srca-restore-test >/dev/null 2>&1; then
  aws rds delete-db-instance --db-instance-identifier srca-restore-test --skip-final-snapshot \
    --delete-automated-backups --query 'DBInstance.DBInstanceStatus' --output text \
    && aws rds wait db-instance-deleted --db-instance-identifier srca-restore-test
fi

echo "--- Secrets (recoverable for 7 days; RDS deletes its own master secret)"
for s in srca/prod/db-app srca/prod/app; do
  aws secretsmanager delete-secret --secret-id "$s" --recovery-window-in-days 7 --query DeletionDate --output text
done

echo "--- IAM instance role and profile (the shared Beanstalk service role is kept)"
aws iam remove-role-from-instance-profile --instance-profile-name "$EC2_ROLE" --role-name "$EC2_ROLE"
aws iam delete-instance-profile --instance-profile-name "$EC2_ROLE"
aws iam delete-role-policy --role-name "$EC2_ROLE" --policy-name srca-eb-ec2-role-policy
for p in $(aws iam list-attached-role-policies --role-name "$EC2_ROLE" \
             --query 'AttachedPolicies[].PolicyArn' --output text 2>/dev/null); do
  aws iam detach-role-policy --role-name "$EC2_ROLE" --policy-arn "$p"
done
aws iam delete-role --role-name "$EC2_ROLE"

echo "--- DB_INIT.md leftovers (endpoints stack and bundle bucket), if any"
if aws cloudformation describe-stacks --stack-name srca-prod-dbinit-endpoints >/dev/null 2>&1; then
  aws cloudformation delete-stack --stack-name srca-prod-dbinit-endpoints \
    && aws cloudformation wait stack-delete-complete --stack-name srca-prod-dbinit-endpoints
fi
if aws s3api head-bucket --bucket "srca-prod-dbinit-${ACCOUNT_ID}" 2>/dev/null; then
  aws s3 rm "s3://srca-prod-dbinit-${ACCOUNT_ID}" --recursive --only-show-errors
  aws s3api delete-bucket --bucket "srca-prod-dbinit-${ACCOUNT_ID}"
fi

echo "--- Network stack"
aws cloudformation delete-stack --stack-name "$STACK" \
  && aws cloudformation wait stack-delete-complete --stack-name "$STACK"
aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null \
  || echo "Network stack deleted."
)
```

3. **Afterwards:** remove the `@` and `www` records in Cloudflare. The final RDS
   snapshot costs about US$0.095 per GB-month until it is deleted
   (`aws rds delete-db-snapshot --db-snapshot-identifier …`). The ACM certificate and
   the SES identity cost nothing and can stay. The secrets can be restored within 7
   days with `aws secretsmanager restore-secret`.

---

## (n) Restore test

Spec 15 asks for a tested restore: a point-in-time restore to a new instance, a copy
of the app pointed at it, `npm run smoke`, and the date and result recorded in
[`../docs/RUNBOOK.md`](../docs/RUNBOOK.md). The restored instance is private like
production (no public address, and there is no NAT gateway or VPN), so a laptop cannot
reach it. The "local copy of the app" runs in a CloudShell VPC environment instead,
the same way `DB_INIT.md` reaches the production database.

Production is never touched: the restore reads RDS's backups, and every later command
names `srca-restore-test`. The restored copy runs with `EMAIL_MODE` unset (`log`), so
it sends no email. Cost: one more `db.t4g.micro` and the `DB_INIT.md` endpoints, both
billed by the hour, for the hour or so this takes.

**n.1 Restore** (regular CloudShell tab). It restores to the latest restorable time
(usually within the last 5 minutes) into the private subnets with `db-sg`, without
backups or deletion protection, since it is deleted again in n.5.

```bash
(
set -euo pipefail
source ~/srca-vars.sh
srca_need DB_SG DB_SUBNET_GROUP
RESTORE_ID=srca-restore-test
if aws rds describe-db-instances --db-instance-identifier "$RESTORE_ID" >/dev/null 2>&1; then
  echo "$RESTORE_ID already exists; not restoring again."
else
  echo "Restoring $DB_ID as of: $(aws rds describe-db-instances --db-instance-identifier "$DB_ID" \
    --query 'DBInstances[0].LatestRestorableTime' --output text)"
  aws rds restore-db-instance-to-point-in-time \
    --source-db-instance-identifier "$DB_ID" \
    --target-db-instance-identifier "$RESTORE_ID" \
    --use-latest-restorable-time \
    --db-instance-class db.t4g.micro --storage-type gp3 \
    --db-subnet-group-name "$DB_SUBNET_GROUP" --vpc-security-group-ids "$DB_SG" \
    --no-publicly-accessible --no-multi-az --no-deletion-protection \
    --backup-retention-period 0 \
    --ca-certificate-identifier rds-ca-rsa2048-g1 \
    --engine-lifecycle-support open-source-rds-extended-support-disabled \
    --tags Key=Project,Value=srca Key=Environment,Value=restore-test \
    --query 'DBInstance.[DBInstanceIdentifier,DBInstanceStatus]' --output text
fi
echo "Waiting for $RESTORE_ID (usually 10 to 20 minutes)..."
for i in 1 2 3; do aws rds wait db-instance-available --db-instance-identifier "$RESTORE_ID" && break; done
aws rds describe-db-instances --db-instance-identifier "$RESTORE_ID" \
  --query 'DBInstances[0].{Status:DBInstanceStatus,Endpoint:Endpoint.Address,Encrypted:StorageEncrypted,Public:PubliclyAccessible,Created:InstanceCreateTime}' \
  --output table
)
```

Write down the "as of" time and how long the restore took.

**n.2 The VPC environment and the app bundle.** Do `DB_INIT.md` steps 2, 3 and 4 (the
endpoints stack, the bucket with `db-init.env`, and the VPC environment `srca-dbinit`).
Step 1's `srca-db-init.zip` is not needed. Then, in the **regular** tab, build the app
with its production dependencies, and stage it with a settings file that points at
the restored instance:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
BUCKET="srca-prod-dbinit-${ACCOUNT_ID}"
RESTORE_HOST="$(aws rds describe-db-instances --db-instance-identifier srca-restore-test \
  --query 'DBInstances[0].Endpoint.Address' --output text)"
case "$RESTORE_HOST" in srca-restore-test.*) ;; *) echo "No endpoint for srca-restore-test yet."; false ;; esac
rm -rf ~/srca-restore && mkdir -p ~/srca-restore && cd ~/srca-restore
unzip -q ~/srca-web.zip
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
rm -f ~/srca-restore.zip && zip -qr ~/srca-restore.zip . && ls -lh ~/srca-restore.zip
printf "DB_HOST='%s'\n" "$RESTORE_HOST" > ~/restore.env
aws s3 cp ~/srca-restore.zip "s3://${BUCKET}/srca-restore.zip" --only-show-errors
aws s3 cp ~/restore.env "s3://${BUCKET}/restore.env" --only-show-errors
rm -rf ~/srca-restore ~/srca-restore.zip ~/restore.env
)
```

**n.3 Run the app and the smoke test** (in the **VPC environment's** tab). The app
starts on port 8080 with `NODE_ENV` unset, as in step (j): it needs only the database
settings, and plain HTTP on `localhost` then works.

```bash
(
set -euo pipefail
cd ~
B=s3://srca-prod-dbinit-366622680836
for f in srca-restore.zip db-init.env restore.env; do
  aws s3 cp --region ap-southeast-2 "$B/$f" . --only-show-errors
done
rm -rf srca-restore && mkdir srca-restore && cd srca-restore && unzip -q ../srca-restore.zip
node --version
set -a; . ../db-init.env; . ../restore.env; set +a
case "$DB_HOST" in srca-restore-test.*) ;; *) echo "DB_HOST is not the restored instance. Stop."; false ;; esac
DB_PASSWORD="$(aws secretsmanager get-secret-value --secret-id srca/prod/db-app \
  --query SecretString --output text | jq -r .password)"
export DB_PASSWORD DB_USERNAME=srca_app DB_SSL=true PORT=8080
unset NODE_ENV EMAIL_MODE PUBLIC_BASE_URL
node server.js > ~/srca-restore-server.log 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null || true' EXIT
for i in $(seq 30); do curl -sf -o /dev/null http://localhost:8080/api/health && break; sleep 2; done
date -u +"Smoke test at %Y-%m-%d %H:%M UTC against $DB_HOST"
BASE_URL=http://localhost:8080 node scripts/smoke.mjs
)
tail -n 5 ~/srca-restore-server.log
rm -rf ~/srca-restore ~/srca-restore.zip ~/restore.env ~/srca-restore-server.log
```

Expect `All 11 checks passed.` The home page and the data pages read the restored
database, so a pass shows the backup holds a working copy of the site. If the smoke
test cannot connect, read the five log lines the block prints before it deletes the
log: `password authentication failed` means the `srca_app` password was rotated after
the restore point, so the restored copy still has the old one (restore again from a
later point); a TLS error means the CA in n.1 differs from
`certs/rds-global-bundle.pem`.

**n.4 Delete the restored instance** (regular tab). This names only
`srca-restore-test` and refuses anything else:

```bash
(
set -euo pipefail
source ~/srca-vars.sh
RESTORE_ID=srca-restore-test
[ "$RESTORE_ID" != "$DB_ID" ] || { echo "Refusing to delete production."; false; }
aws rds delete-db-instance --db-instance-identifier "$RESTORE_ID" \
  --skip-final-snapshot --delete-automated-backups \
  --query 'DBInstance.[DBInstanceIdentifier,DBInstanceStatus]' --output text
aws rds wait db-instance-deleted --db-instance-identifier "$RESTORE_ID" && echo "$RESTORE_ID deleted"
)
```

**n.5 Clean up** with `DB_INIT.md` step 7 (the VPC environment, the endpoints stack and
the bucket with everything in it).

**n.6 Record** the date, the restore point, how long the restore took, and the smoke
result in the table in [`../docs/RUNBOOK.md`](../docs/RUNBOOK.md) ("Restore test").

---

## What is not verified

The commands were checked against the AWS CLI reference and the Elastic Beanstalk, RDS,
IAM, ACM and CloudShell guides, then run in account `366622680836` on 2026-12-01. What
that run built is recorded in `../docs/infrastructure.md`, "Production environment
(built 2026-12-01)":

- (a) the network stack `srca-prod-network` from `vpc.yaml`, with the four security
  groups and no NAT gateway;
- (b) the RDS instance `srca-prod-db` (PostgreSQL 17.12);
- (c) the secrets `srca/prod/db-app` and `srca/prod/app`;
- (d) the instance role `srca-eb-ec2-role` and the Beanstalk service role;
- (e) the database `srca`, initialised with `scripts/db-init.mjs --seed-demo`
  (`DB_INIT.md`);
- (f) the Beanstalk application `srca-web` and environment `srca-prod`, with the HTTPS
  listener and the five environment secrets, reachable at the hidden preview address
  (a random name prefix instead of f.4's `srca-prod`, see the note after f.4);
- SES production access, granted.

Recorded in `../docs/RUNBOOK.md`:

- the post-deploy check's `/api/health/deep` on the preview address, 2026-12-01:
  `client.ip` was the admin's own public address and `client.protocol` was `https`,
  so the two trusted proxy hops are right ("Health checks");
- the restore test (n), 2026-12-01: a point-in-time restore of `srca-prod-db` to a new
  private instance, the app run against it in the `srca-dbinit` VPC environment on
  CloudShell's Node 20, and all 11 smoke checks passed ("The restore test").

Not recorded there, so still unverified until someone records the result:

- Step (h) for the apex: `solomonriseandcare.org` and `www` still point at the
  placeholder, so the apex records, the `www` redirect and HSTS on the apex have not
  been checked. The launch checklist in `../docs/RUNBOOK.md` does it.
- Security groups (f.3 note): whether Beanstalk, with
  `DisableDefaultEC2SecurityGroup=true` and only `aws:elbv2:loadbalancer
  SecurityGroups=alb-sg` (the guide's Example 3), also creates a load balancer group
  of its own. Step (g) block 3 checks it; the troubleshooting table covers both
  outcomes.
- `eb init` and `eb config save` in (i) with CloudShell's credentials. The AWS CLI
  fallback is there if they fail.
- SES (g2): a message sent by the app through the instance role (block 5) and the
  headers of a test message (block 4). With production access granted, the sandbox
  behaviour behind the `identity/*` resource in the instance role's policy no longer
  applies, and the resource can be narrowed to the domain identity (`iam/README.md`);
  run block 3 again after narrowing it.
- The optional values outside the documented character set: a sender name in
  `MAIL_FROM` (f.3 note) and a second fingerprint in `TWA_SHA256_FINGERPRINTS`
  (`../twa/README.md`). The defaults avoid both.
- Step (j): option 1 is not recorded in `../docs/infrastructure.md`; option 2 (SSM
  Agent and AWS CLI on the Beanstalk AL2023 image) has not been run.
