# Architecture

How SRCA's system is deployed and how a request travels through it (build spec §17,
§18 "IS 404 PDF content", §20). Every value here comes from `infra/vpc.yaml`,
`.ebextensions/01-options.config`, `.platform/nginx/` and `docs/infrastructure.md`
("Production environment (built 2026-12-01)"). Anything that is not built is labelled
**Not built**.

## Deployment diagram

```mermaid
flowchart TB
  people["Visitors, staff and field phones<br/>browsers, the field PWA, the Android app"]
  cf["Cloudflare DNS, zone solomonriseandcare.org<br/>apex and preview-rl9vjv: CNAME, DNS only, to the Beanstalk name<br/>www, admin, field: proxied redirects"]

  subgraph aws["AWS account 366622680836, Region ap-southeast-2 (Sydney)"]
    direction TB
    subgraph vpc["VPC srca-prod-vpc, 10.42.0.0/16, CloudFormation stack srca-prod-network"]
      direction TB
      igw["Internet gateway srca-prod-igw<br/>NAT gateway: Not built"]
      alb["Application Load Balancer, alb-sg<br/>in both public subnets<br/>:443 HTTPS with the ACM certificate<br/>:80 HTTP, redirected by nginx"]
      subgraph az1["Availability Zone 1"]
        direction TB
        subgraph pub1["Public subnet srca-prod-public-1, 10.42.0.0/24"]
          ec2a["EC2 t4g.small, app-sg<br/>Amazon Linux 2023<br/>nginx :80 to Node.js 24 :8080<br/>the instance that always runs"]
        end
        subgraph priv1["Private subnet srca-prod-private-1, 10.42.10.0/24"]
          rds["RDS srca-prod-db, db-sg<br/>PostgreSQL 17.12, db.t4g.micro<br/>20 GB gp3, encrypted, single-AZ"]
          cs["CloudShell VPC environment, cloudshell-sg<br/>only while someone runs it"]
        end
      end
      subgraph az2["Availability Zone 2"]
        direction TB
        subgraph pub2["Public subnet srca-prod-public-2, 10.42.1.0/24"]
          ec2b["EC2 t4g.small, app-sg<br/>second instance, only while<br/>Auto Scaling runs two"]
        end
        subgraph priv2["Private subnet srca-prod-private-2, 10.42.11.0/24"]
          standby["RDS Multi-AZ standby<br/>Not built"]
        end
      end
    end
    acm["ACM certificate<br/>solomonriseandcare.org, *.solomonriseandcare.org"]
    sm["Secrets Manager<br/>srca/prod/db-app, srca/prod/app,<br/>RDS-managed master secret"]
    ses["SES, domain identity solomonriseandcare.org<br/>Easy DKIM, MAIL FROM mail.solomonriseandcare.org"]
    cw["CloudWatch Logs<br/>/aws/elasticbeanstalk/srca-prod/..., 14 days"]
  end

  people -->|"1 DNS lookup"| cf
  people -->|"2 HTTPS :443, or HTTP :80"| igw
  igw --> alb
  acm -.->|"certificate on the :443 listener"| alb
  alb -->|"3 HTTP :80 with X-Forwarded-Proto and X-Forwarded-For"| ec2a
  alb -.->|"when scaled out"| ec2b
  ec2a -->|"4 PostgreSQL :5432 over TLS as srca_app"| rds
  ec2b -.-> rds
  cs -.->|"5432, setup and restore test only"| rds
  ec2a -->|"5 outbound HTTPS from the instance's public IP"| sm
  ec2a --> ses
  ec2a --> cw
```

**Reading the diagram.**

- Auto Scaling runs 1 instance, and 2 at most, across the two public subnets (one per
  Availability Zone). AWS chooses which zone the single instance runs in, and RDS
  places the single-AZ database in one of the two private subnets of its DB subnet
  group `srca-prod-db-subnets`. The diagram draws both in zone 1. To see the real
  zones: `infra/README.md` step (g), second block, item 5 (instances), and
  `aws rds describe-db-instances --db-instance-identifier srca-prod-db --query 'DBInstances[0].AvailabilityZone'`.
- `vpc.yaml` picks the two zones with `!Select [0, !GetAZs '']` and
  `!Select [1, !GetAZs '']`: the first two zones that `!GetAZs` returns for the
  account in the Region.
- Dashed lines are paths used only some of the time.

## Components

| Component | What it is | Source |
|---|---|---|
| VPC | `srca-prod-vpc`, `10.42.0.0/16` (`vpc-02100044d1ae66a2b`), DNS support and hostnames on. It overlaps neither the IS 404 labs' `10.10.0.0/16` nor the default VPC | `infra/vpc.yaml`, `docs/infrastructure.md` |
| Public subnets | `srca-prod-public-1` `10.42.0.0/24` (zone 1) and `srca-prod-public-2` `10.42.1.0/24` (zone 2). Public IPs on launch. One route table whose default route `0.0.0.0/0` goes to the internet gateway | `infra/vpc.yaml` |
| Private subnets | `srca-prod-private-1` `10.42.10.0/24` (zone 1) and `srca-prod-private-2` `10.42.11.0/24` (zone 2). Their route table has no route to the internet. They form the DB subnet group `srca-prod-db-subnets` | `infra/vpc.yaml` |
| Internet gateway | `srca-prod-igw`. No NAT gateway (`docs/DECISIONS.md` §1) | `infra/vpc.yaml` |
| Application Load Balancer | A dedicated ALB (`LoadBalancerType: application`, not shared) in both public subnets. Listener 443: HTTPS with the ACM certificate and the TLS policy `ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09`. Listener 80: HTTP. Both forward to port 80 on the instances. Health check `GET /api/health`, expecting 200 | `.ebextensions/01-options.config` |
| Elastic Beanstalk | Application `srca-web`, environment `srca-prod` (`e-vbuhpcsnsj`), platform Node.js 24 on Amazon Linux 2023, load-balanced, enhanced health. Deployments `RollingWithAdditionalBatch`, batch size 1 | `docs/infrastructure.md`, `.ebextensions/01-options.config` |
| EC2 instances | `t4g.small` (Arm) in the public subnets, Auto Scaling 1 to 2. Each runs nginx on port 80 and the app (`web: node server.js`) on port 8080. Instance role `srca-eb-ec2-role` | `docs/infrastructure.md`, `.ebextensions/01-options.config`, `Procfile` |
| RDS | `srca-prod-db`: PostgreSQL 17.12, `db.t4g.micro`, 20 GB gp3, encrypted, not publicly accessible, single-AZ, deletion protection on, 7-day automated backups, CA `rds-ca-rsa2048-g1`. Database `srca` | `docs/infrastructure.md` |
| Secrets Manager | `srca/prod/db-app` (the `srca_app` login) and `srca/prod/app` (`SESSION_SECRET`, `MFA_ENC_KEY`, `IP_HASH_SALT`), delivered to the app as Beanstalk environment secrets; plus the master secret that RDS manages | `docs/infrastructure.md`, `.ebextensions/01-options.config` |
| SES | Domain identity `solomonriseandcare.org` with Easy DKIM (three CNAMEs in Cloudflare) and the MAIL FROM domain `mail.solomonriseandcare.org`. Production access granted. The app sends from `MAIL_FROM`: `contact@solomonriseandcare.org` by default (`src/config.js`); production's property is `hello@` until the contact@ mailbox exists | `docs/infrastructure.md` |
| ACM | One certificate for `solomonriseandcare.org`, `*.solomonriseandcare.org`, `solomonriseandcareassociation.org` and `*.solomonriseandcareassociation.org`, validated by DNS through Cloudflare | `docs/infrastructure.md` |
| CloudWatch Logs | The app's JSON log lines, nginx and Beanstalk's deployment logs, kept 14 days | `docs/DECISIONS.md` §42, `infra/README.md` step f.3 |
| Cloudflare DNS | DNS for the domain (not Route 53). Since the launch on 2026-12-03 the app answers at `solomonriseandcare.org`, a DNS-only CNAME (flattened at the apex) to `srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com`; `www` and `admin.` are proxied redirects, and the old preview name `preview-rl9vjv.solomonriseandcare.org` still points at the same environment until its record is replaced | `docs/infrastructure.md` |

### Security groups

| Group | ID | Allows in | Attached to |
|---|---|---|---|
| `alb-sg` | `sg-0c2741997cef19727` | TCP 80 and 443 from anywhere | The load balancer |
| `app-sg` | `sg-04702a24154675a6c` | TCP 80 from `alb-sg` only | The EC2 instances |
| `db-sg` | `sg-07c0eafdf91b0dbf6` | TCP 5432 from `app-sg` and `cloudshell-sg` only | The RDS instance |
| `cloudshell-sg` | `sg-0dc7e3e305db3556a` | Nothing | CloudShell VPC environments (source group for reaching the database) |

Rules from `infra/vpc.yaml`; IDs from `docs/infrastructure.md`. `infra/README.md` step
(g) block 3 lists the groups actually attached to the load balancer and the instances,
including any group Beanstalk adds itself.

**Temporary, not part of the lasting design:** the stack `srca-prod-dbinit-endpoints`
(a Secrets Manager interface endpoint, an S3 gateway endpoint and the group
`srca-prod-dbinit-endpoint-sg`) and the bucket `srca-prod-dbinit-366622680836`. They
exist only so a CloudShell VPC environment can reach Secrets Manager and S3 without a
NAT gateway, and are deleted after the last database change (`infra/DB_INIT.md` step 7,
`docs/infrastructure.md`).

## Traffic flow, from the internet to the database

1. **DNS (Cloudflare).** A browser looks up the site's name. Today that name is
   `preview-rl9vjv.solomonriseandcare.org`; Cloudflare answers with a CNAME to the
   Beanstalk name `srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com`, which resolves
   to the load balancer's public addresses. The record is **DNS only**: traffic goes
   straight to AWS and never through Cloudflare's proxy. At launch the apex
   `solomonriseandcare.org` becomes a DNS-only CNAME to the same name (Cloudflare
   flattens a CNAME at the apex), and `www` a proxied record that Cloudflare redirects
   to the apex (`infra/README.md` step (h)).
2. **Load balancer (public subnets, `alb-sg`).** The request enters the VPC through
   the internet gateway and reaches the ALB on port 443 or 80. On 443 the ALB ends TLS
   with the ACM certificate. Either way it forwards plain HTTP to port 80 on a healthy
   instance and adds `X-Forwarded-Proto` (`https` or `http`) and `X-Forwarded-For`.
3. **HTTP to HTTPS redirect (nginx on the instance, `app-sg`).** nginx answers any
   request that reached the ALB on port 80 (`X-Forwarded-Proto: http`) with a 301 to
   `https://` and the same host and path
   (`.platform/nginx/conf.d/elasticbeanstalk/https_redirect.conf`). The ALB's health
   checks call `/api/health` on port 80 without that header, so they are not
   redirected. nginx accepts request bodies up to 52 MB (`upload.conf`) and passes
   everything else to the app on port 8080.
4. **The app (Node.js 24, Express 5).** It trusts exactly two proxy hops (the ALB and
   nginx), so it sees the visitor's own address and the `https` protocol. It reads its
   settings and secrets from environment variables only; Beanstalk filled the secret
   ones from Secrets Manager when the instance started.
5. **The database (private subnets, `db-sg`).** The app connects to RDS on port 5432
   over TLS (`DB_SSL=true`, checked against the RDS CA bundle in `certs/`) as
   `srca_app`, the least-privileged role. Nothing outside `app-sg` and `cloudshell-sg`
   can reach port 5432, and the database has no public address.
6. **The response** returns the same way: app, nginx, ALB, browser.

**Outbound calls from the app.** The instances have public IPs and reach AWS services
and the internet through the internet gateway (no NAT gateway): Secrets Manager when an
instance starts, SES to send email, CloudWatch Logs for the log stream, the Nager.Date
holidays API once a day, the Cost Explorer API once a day (the admin's Spending & traffic
page), the Claude API (Anthropic) when an admin asks for an AI draft of the quarterly
report, and the npm registry while Beanstalk installs packages during a deploy. The private subnets have no route out, so the database cannot call the
internet.

**Operators** work only in AWS CloudShell, in the browser (`infra/README.md`). Steps that
need the database (initialising it, `create-admin`, the restore test) run in a
CloudShell VPC environment in a private subnet with `cloudshell-sg`.

## Application architecture

One Node.js 24 / Express 5 app serves three surfaces from the same process and database:
the public website, the staff admin at `/admin` and the offline-first field app at
`/field/`. Pages are rendered on the server with EJS, with small vanilla JavaScript
modules and no build step. All data, including sessions, images and PDFs, lives in
PostgreSQL 17, reached through Knex as `srca_app`, so the load balancer can send any
request to any instance (only the rate-limit counters are kept per instance). Public figures are
computed by SQL views from approved field entries only, and every public word and image
comes from versioned CMS blocks that staff edit in the admin. Field staff record visits,
figures, photos and consents on their phones (IndexedDB and a service worker) and the
app sends them through idempotent `/api/field/*` calls when there is signal; staff review
each entry before anything reaches the public site. Background jobs (the nightly
check-in dates, the holidays refresh, the weekly summary email, the 15-minute
entries-to-review email, report reminders, the daily AWS cost copy) run inside the
app process. Since the admin and field app redesign (DECISIONS §64 to §91) the app also
calls the AWS Cost Explorer API once a day (read-only, for the admin's Spending & traffic
page), and staff and field app pages load satellite map tiles from Esri in the browser
(never on the public pages). Since the final polish (DECISIONS §124, §128) the app also
calls the **Claude API** (Anthropic) when an admin asks for an AI draft of the quarterly
report, from the server with the key in Secrets Manager and only the public facts of the
quarter, and fetches Solomon Islands holidays from Nager.Date (production only); jobs send
project update emails each evening and resume a quarterly report's sending. No new
browser origin: the share buttons are plain links, and the content security policy is
unchanged. The README's "How the pieces fit" and "Outside services" sections have the
longer description.

## Not built

| Item | Status | Where it is described |
|---|---|---|
| NAT gateway and private app subnets | **Not built** (decision: no NAT). The hardening option, with its cost | `docs/DECISIONS.md` §1, `docs/COSTS.md` ("Options that cost more") |
| RDS Multi-AZ standby | **Not built** (single-AZ). The option and its cost | `docs/COSTS.md` |
| Route 53 | **Not used**; DNS is on Cloudflare | `docs/DECISIONS.md` §42 |
| Cloudflare proxy in front of the app | **Not used** for the app's names (DNS only) | `infra/README.md` step (h) |
| `solomonriseandcare.org` serving the app | **Not yet**: the apex points at the placeholder until launch | `docs/infrastructure.md`, `docs/RUNBOOK.md` ("Launch checklist") |
| AI features | **Built:** the quarterly report's AI draft (Claude API, DECISIONS §124). **Deferred:** inquiry triage and draft replies (AI_PLAN Features 1 and 2) | `docs/AI_PLAN.md` |
