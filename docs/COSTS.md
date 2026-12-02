# Monthly running costs (AWS in Sydney, and costs outside AWS)

Build spec 17.9. The AWS part is below; the costs outside AWS, and what is known about
SRCA's budget, are in "SRCA's budget and costs outside AWS". AWS prices checked on
**2026-12-01**, in US dollars, on-demand, Region `ap-southeast-2` (Asia Pacific,
Sydney), before tax. A month is 730 hours. The
architecture is the one in `infra/README.md`: Elastic Beanstalk with an Application
Load Balancer, `t4g.small` instances in public subnets (no NAT gateway), RDS for
PostgreSQL `db.t4g.micro` single-AZ with 20 GiB gp3, three Secrets Manager secrets,
SES, CloudWatch Logs, and DNS on Cloudflare.

## Summary

| Scenario | Monthly (USD) | In one line |
|---|---:|---|
| Low | **68** | One instance all month, little traffic. |
| Typical | **71** | One instance, a second one for about 10% of the month, moderate traffic. |
| High | **105** | Two instances all month, busy month (150 GB out, 5,000 emails). |

Most of the bill is fixed and paid before any visitor arrives: the load balancer
(US$18.40), the database with its storage (US$21.01), one instance (US$15.48) and
three public IPv4 addresses (US$10.95), together US$65.84. The high month is mostly a
second instance and more traffic. Traffic-driven items stay under a dollar or two
until traffic is far above what SRCA expects.

Free tiers are **not** counted, except the ones every account always gets (100 GB of
data transfer out a month across AWS, 5 GB of CloudWatch Logs data, the first 10
CloudWatch alarms). Whether account 366622680836 has any newer-account free tier or
credits was not checked; if it has, the bill is lower.

## Line items

| Item | Unit price (Sydney) | Low | Typical | High |
|---|---|---:|---:|---:|
| EC2 `t4g.small`, Linux | $0.0212 per hour ($15.48 per instance-month) | 15.48 | 17.02 | 30.95 |
| EBS root volume, gp3, 8 GiB per instance | $0.096 per GB-month | 0.77 | 0.84 | 1.54 |
| Public IPv4 addresses: ALB 2, plus 1 per instance | $0.005 per address-hour ($3.65 a month) | 10.95 | 11.32 | 14.60 |
| Application Load Balancer, hours | $0.0252 per hour | 18.40 | 18.40 | 18.40 |
| Application Load Balancer, LCUs | $0.008 per LCU-hour | 0.18 | 0.58 | 5.84 |
| RDS `db.t4g.micro`, PostgreSQL, single-AZ | $0.025 per hour | 18.25 | 18.25 | 18.25 |
| RDS storage, gp3, 20 GiB single-AZ | $0.138 per GB-month | 2.76 | 2.76 | 2.76 |
| RDS backup storage beyond the free amount | $0.095 per GB-month | 0.00 | 0.00 | 0.47 |
| Secrets Manager: 3 secrets | $0.40 per secret-month, $0.05 per 10,000 API calls | 1.20 | 1.20 | 1.20 |
| SES outbound email | $0.16 per 1,000 (Essentials plan) | 0.03 | 0.16 | 0.80 |
| CloudWatch Logs ingestion beyond 5 GB | $0.67 per GB | 0.00 | 0.00 | 2.01 |
| Data transfer out to the internet beyond 100 GB | $0.114 per GB (first 10 TB) | 0.00 | 0.00 | 5.70 |
| Data transfer between Availability Zones | $0.01 per GB in each direction | 0.04 | 0.20 | 1.00 |
| S3 (Beanstalk source bundles) | $0.025 per GB-month | 0.01 | 0.01 | 0.05 |
| EC2 CPU credits (T4g Unlimited) | $0.04 per vCPU-hour of surplus | 0.00 | 0.00 | 1.00 |
| Route 53 | not used (DNS is on Cloudflare) | 0.00 | 0.00 | 0.00 |
| **Total** | | **68.05** | **70.75** | **104.57** |

## Assumptions

**Instances.** `t4g.small` (2 vCPU, 2 GiB, Arm). Auto Scaling runs between 1 and 2.
Low: one instance all month. Typical: one instance, plus a second for about 73 hours
(1.1 instance-months). High: two all month. Deployments use an extra batch that runs a
temporary instance for a few minutes; that rounds to cents. `t3.small` would cost
$0.0264 an hour ($19.27 a month), $3.80 more per instance.

**Root volume.** 8 GiB of gp3 per instance. This is an assumption: the size and type
Beanstalk gives an Amazon Linux 2023 instance by default were not confirmed.

**CPU credits.** T4g instances in Unlimited mode pay for CPU above their baseline. Low
and typical assume none; high assumes 25 vCPU-hours of surplus in the month.

**Public IPv4.** AWS charges for every public IPv4 address, in use or idle. The ALB
holds one address per Availability Zone (two subnets, so two); it may hold more while
it scales under load. Each instance has one because the app subnets are public. RDS has
none (not publicly accessible).

**Load balancer.** One ALB all month. An LCU is the highest of four measures per hour:
25 new connections a second, 3,000 active connections a minute, 1 GB processed an hour,
or 1,000 rule evaluations a second. Low assumes an average of 0.03 LCU, typical 0.1 LCU
(a few people on the site and phones syncing), high 1 LCU.

**Database.** `db.t4g.micro` (2 vCPU, 1 GiB), single-AZ, 20 GiB gp3 (gp3 under 400 GiB
includes its baseline IOPS, so no IOPS charge). Storage autoscaling may grow it toward
100 GiB if photos fill it; each extra GiB adds $0.138 a month. Backups: AWS states
there is no charge for backup storage up to 100% of the database's provisioned
storage in the Region. Seven days of backups of a database under about 10 GB stay
inside the free 20 GB; high assumes 5 GB over. CloudWatch Database Insights Standard
mode (on by default) is free. RDS Extended Support is turned off at creation.

**Secrets Manager.** `srca/prod/db-app`, `srca/prod/app` and the master secret that
RDS manages (also billed). Beanstalk reads the two app secrets when an instance boots
or restarts, and RDS rotates the master secret weekly; that is a few hundred API calls
a month, a fraction of a cent.

**SES.** The pricing page says new SES accounts, and account-and-Region combinations
with no SES activity since 1 June 2025, start on the Essentials plan from 21 July 2026:
$0.16 per 1,000 emails and no monthly fee. The plan can be switched to à la carte
pricing ($0.10 per 1,000). Volumes: low 200, typical 1,000, high 5,000 emails a month
(invites, inquiry auto-replies, staff notifications, the weekly summary). Since the
admin redesign each email may carry the SRCA logo inline (about 10 KB), a few MB a month
at most: a fraction of a cent at $0.12 per GB.

**Since the admin and field app redesign (December 2026).** The app reads AWS costs
from Cost Explorer once a day for the Spending & traffic page, at US$0.01 a call: about
US$0.30 a month, plus at most one call an hour when an admin chooses Check now
(DECISIONS §87). The satellite map uses Esri World Imagery on the ArcGIS Location
Platform's free tier (2 million basemap tiles a month free, then US$0.15 per 1,000);
SRCA's expected 20,000 to 100,000 tiles a month cost nothing, and the account is kept
without a payment method (DECISIONS §68). Page views are counted in the app's own
database at no extra cost. The admin's budget line shows US$70 a month (the brief's
figure); the AWS Budgets alert is still US$25 until Julian changes it.

**CloudWatch Logs.** The app logs one JSON line per request to stdout and Beanstalk
streams it, with the nginx and deployment logs, to CloudWatch Logs (14-day retention,
`infra/README.md` step f.3). Low and typical stay under the always-free 5 GB a month;
high assumes 8 GB. Beanstalk's two Auto Scaling alarms are inside the 10 free alarms.

**Data transfer.** Inbound is free. The first 100 GB out to the internet each month is
free, counted across all AWS services and Regions. A first visit to Home with the map
is a few MB; return visits and the field app use the cache. Low and typical stay under
100 GB; high assumes 150 GB. Between Availability Zones (ALB to instance, instance to
RDS when they are in different zones) AWS charges $0.01 per GB in each direction; data
between RDS and EC2 in the same zone is free.

**S3.** Each application version is a zip of a few tens of MB in the Beanstalk bucket.
Up to 2 GB of old versions costs cents.

**Not charged:** Elastic Beanstalk itself, the ACM public certificate, AWS Shield
Standard, CloudShell, Cloudflare DNS (free plan), Database Insights Standard mode.
The AWS managed KMS keys `aws/rds` and `aws/secretsmanager` were assumed to have no
monthly fee; their price was not fetched.

**One-off.** `infra/DB_INIT.md` runs a Secrets Manager interface endpoint in one
Availability Zone for the hour or so of database initialisation ($0.013 per hour plus
$0.01 per GB): a few cents each time it is used.

## Options that cost more

| Option | Extra per month | Notes |
|---|---:|---|
| Multi-AZ RDS (`db.t4g.micro`) | **+21.74** | Instance $0.051 an hour instead of $0.025 (+$18.98), storage $0.276 per GB-month instead of $0.138 (+$2.76 for 20 GiB). Replication between the zones is free. |
| Private app subnets with one NAT gateway (the hardening option in spec 17.2) | **+about 43** | $0.059 per NAT gateway-hour ($43.07) plus $0.059 per GB processed (about $0.30 for 5 GB of package installs, SES and Secrets Manager calls). The NAT gateway's public address ($3.65) replaces the instances' addresses (−$3.65 to −$7.30). With one NAT gateway, losing its zone cuts both instances off from the internet. |
| The same with a NAT gateway in each zone | **+about 90** | Two gateways, two addresses. |
| Interface endpoints instead of NAT | **+about 57 and up** | $0.013 per endpoint-hour per zone ($9.49 a month). Secrets Manager, SES and CloudWatch Logs in two zones is six endpoints. It still leaves no route to the npm registry, which Beanstalk uses to install packages at deploy time, so it does not replace a NAT gateway here. |
| `t3.small` instead of `t4g.small` | +3.80 per instance | x86 instead of Arm. |

With Multi-AZ RDS and one NAT gateway, the typical month is about US$136.

## SRCA's budget and costs outside AWS

**SRCA's budget is not known.** The brief asks for "costs within SRCA's budget", and
Appendix B of the build spec records the budget as unknown. This file therefore cannot
say whether the ranges here fit; SRCA compares them with its own budget. The AWS
Budgets alert "Solomon Rise and Care Budget" is US$25 a month, below the expected AWS
bill, so it fires every month; the team chose to leave it (`docs/infrastructure.md`).
At hand-over SRCA sets it to its own limit.

Costs outside AWS, as recorded in `docs/infrastructure.md`:

| Item | Cost | Notes |
|---|---|---|
| Google Workspace, Business Starter | About US$7 a month; US$0 if SRCA is approved for Google for Nonprofits | Staff mailboxes, the `contact@` group and the `no-reply@` alias |
| Google Play Console | US$25 once | Only if SRCA publishes the Android app on Google Play. The demo uses a sideloaded APK instead (2026-12-01). Moving the app to an organisation account later means a second US$25 registration |
| Domain registration: `solomonriseandcare.org` and `solomonriseandcareassociation.org` | [TEAM RESEARCH: registrar, yearly renewal price of each domain, renewal dates] | |
| Cloudflare | [TEAM RESEARCH: the zone's plan and its price. The AWS figures above assume the free plan for DNS; confirm that the placeholder Worker and the `field` redirect rule are within it] | |
| Claude API (Anthropic), for quarterly report drafts | About US$0.05 to US$0.20 a draft (US$4 per million input tokens, US$20 per million output tokens, `claude-opus-5-5`); at most 3 drafts a day and 30 a month (`AI_DAILY_DRAFTS`, `AI_MONTHLY_DRAFTS`), so a few US dollars a month at most, usually cents a quarter | Prepaid credit with auto-reload off (suggested US$10) and a monthly spend limit, set by Julian in the Claude Console, are the hard cap; every call's tokens are in `ai_requests`. Nothing is spent while the key is unset (DECISIONS §124, §135; `docs/AI_PLAN.md`). Triage and draft replies stay deferred |

**Total per month,** AWS plus Google Workspace: about **US$68 to US$112** (US$68 to
US$105 with Google for Nonprofits), plus the domains and Cloudflare once the team has
filled in those rows. The comparison with buying or configuring other tools is in
`docs/BUILD_CONFIGURE_BUY.md`.

## Sources

Every price above comes from the JSON price files that the AWS pricing pages load and
render (`https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/…`), fetched on
2026-12-01, or from the text of the pricing pages themselves. The publication date in
each file's manifest is shown.

| Service | Price file (Sydney section used) or page |
|---|---|
| EC2 instances | `ec2/USD/current/ec2-ondemand-without-sec-sel/Asia Pacific (Sydney)/Linux/index.json` (2026-12-01): `t4g.small` 0.0212, `t3.small` 0.0264 |
| EBS | `ec2/USD/current/ebs.json` (2026-12-01): "Storage General Purpose gp3 GB Mo" 0.096 |
| NAT gateway | `ec2/USD/current/natgateway.json` (2026-12-01): hourly 0.059, per GB 0.059 |
| VPC | `vpc/USD/current/vpc.json` (2026-11-30): in-use and idle public IPv4 0.005 per hour; VPC endpoints 0.013 per hour, 0.01 per GB. Same figures in the text of aws.amazon.com/vpc/pricing |
| Elastic Load Balancing | `elb/USD/current/elb.json` (2026-11-25): ALB hours 0.0252, ALB LCU hours 0.008. LCU dimensions from the text of aws.amazon.com/elasticloadbalancing/pricing |
| RDS for PostgreSQL | `rds/USD/current/rds-postgresql-ondemand.json` (2026-11-27): `db.t4g.micro` single-AZ 0.025, Multi-AZ 0.051; gp3 single-AZ 0.138, Multi-AZ 0.276; "Storage Snapshot" 0.095. Free backup storage up to 100% of provisioned storage from the text of aws.amazon.com/rds/postgresql/pricing; same-AZ RDS–EC2 transfer free from aws.amazon.com/rds/pricing |
| Secrets Manager | `secretsmanager/USD/current/secretsmanager.json` (2026-11-25): secret 0.40, API request 0.000005 |
| Data transfer | `datatransfer/USD/current/datatransfer.json` (2026-11-19): out to internet, first 10 TB 0.114. 100 GB free and $0.01 per GB between zones from the text of aws.amazon.com/ec2/pricing/on-demand |
| EC2 CPU credits | text of aws.amazon.com/ec2/pricing/on-demand: T4g Unlimited $0.04 per vCPU-hour |
| SES | text of aws.amazon.com/ses/pricing: Essentials $0.16 per 1,000, à la carte $0.10 per 1,000, default plan rule; `ses/USD/current/ses.json` (2026-11-04) |
| CloudWatch | `cloudwatch/USD/current/cloudwatch.json` (2026-11-25): "Logs Collected Data Ingestion" 0.67. Free tier (5 GB logs, 10 alarms) and free Database Insights Standard mode from the text of aws.amazon.com/cloudwatch/pricing |
| S3 | `s3/USD/current/s3.json` (2026-11-29): Standard, first 50 TB, 0.025 |

## Not verified

- The default root volume size and type for Beanstalk Amazon Linux 2023 instances
  (8 GiB gp3 assumed).
- The number of public IPv4 addresses the ALB holds under load (2 assumed).
- CloudWatch Logs storage in Sydney: the storage entries in the price file are not
  labelled. It does not matter below the free 5 GB.
- KMS: no charge assumed for the AWS managed keys.
- Route 53 prices were not fetched because Route 53 is not used.
- The free-tier status and credits of account 366622680836.
- Traffic, email and log volumes are estimates, not measurements. Replace them with
  the first month's Cost Explorer figures.
