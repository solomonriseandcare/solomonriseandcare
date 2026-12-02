# AWS evidence for the IS 404 PDF (captured 2026-12-01)

Captured in AWS CloudShell with `infra/README.md` step (i). Every file holds IDs, ARNs and
settings only; environment secrets appear as Secrets Manager ARNs, never values.

| File | What it is |
|---|---|
| `srca-prod-saved-20261201-2031.cfg.yml` | `eb config save srca-prod` (spec 17.6): the settings applied directly to the environment |
| `ebextensions-01-options.config` | The settings that come from the source bundle's `.ebextensions` (not in the saved configuration) |
| `eb-environment-config.yaml` | The environment's full effective configuration (`describe-configuration-settings`) |
| `subnets.txt`, `vpc.json` | The two `aws ec2` commands spec 20 asks for, unchanged |
| `security-groups.txt`, `security-groups.json` | Every security group in the VPC |

**Finding.** Without `aws:elbv2:loadbalancer ManagedSecurityGroup`, Elastic Beanstalk still
created its own load-balancer group (`awseb-e-vbuhpcsnsj-stack-AWSEBLoadBalancerSecurityGroup-…`,
80 and 443 from anywhere, the same rules as `alb-sg`). The load balancer carries both, so
traffic and security are unchanged: `app-sg` accepts port 80 only from `alb-sg`, and `db-sg`
only from `app-sg` and `cloudshell-sg`. For the PDF's diagram, show the four groups of spec
17.2 and note the extra Beanstalk-managed group. `srca-prod-dbinit-endpoint-sg` belongs to the
temporary database-setup stack and is deleted with it (`infra/DB_INIT.md` step 7).
