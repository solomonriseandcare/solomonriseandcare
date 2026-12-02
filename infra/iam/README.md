# Instance role for the Beanstalk instances (`srca-eb-ec2-role`)

Build spec 17.6 asks for least privilege. The EC2 instances in the `srca-prod`
environment run as the role `srca-eb-ec2-role`, through an instance profile with the
same name. The role has three parts:

| Part | File or policy | What it allows |
|---|---|---|
| Trust policy | `ec2-trust-policy.json` | EC2 may assume the role. Nothing else can. |
| Inline policy | `srca-eb-ec2-role-policy.json` | Read the two app secrets; send email from the domain; deny the managed policy's Marketplace and Bedrock actions. |
| Managed policy | `arn:aws:iam::aws:policy/AWSElasticBeanstalkWebTier` | What every Beanstalk web instance needs: log upload to the `elasticbeanstalk-*` S3 bucket, CloudWatch Logs under `/aws/elasticbeanstalk*`, enhanced health reports. Its Marketplace and Bedrock actions are denied by the inline policy (see the note at the end). |

[`../README.md`](../README.md) step (d) creates the role, adds the inline policy,
attaches the managed policy, creates the instance profile, and checks the result with
the IAM policy simulator. Step (g2) checks the SES statement.

## The inline policy, statement by statement

**`ReadTheTwoAppSecrets`**: `secretsmanager:GetSecretValue` on `srca/prod/db-app` and
`srca/prod/app` only. Beanstalk calls it on each instance at boot to fill the
environment secrets in `.ebextensions/01-options.config`. The app never calls Secrets
Manager itself.

- Secrets Manager adds `-` and 6 random characters to every secret ARN. `-??????`
  matches exactly those 6 characters. A trailing `*` would also match any other secret
  whose name starts with `srca/prod/app-`.
  ([Secrets Manager permissions reference](https://docs.aws.amazon.com/secretsmanager/latest/userguide/reference_iam-permissions.html))
- No `kms:Decrypt`. The secrets use the default `aws/secretsmanager` key, which needs no
  extra permission. If they are ever moved to a customer managed key, add
  `kms:Decrypt` on that key's ARN.
  ([Required IAM permissions for environment secrets](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/AWSHowTo.secrets.IAM-permissions.html))
- If a secret is deleted and created again with the same name, it gets a new suffix.
  The policy still matches it. The environment's secret ARNs do not; update them
  ([`../README.md`](../README.md), end of step (l)).

**`SendEmailFromTheDomain`**: `ses:SendEmail` and `ses:SendRawEmail` in this account and
Region, only when the From address is at `solomonriseandcare.org`.

- The app calls the SES v2 `SendEmail` operation with simple (not raw or templated)
  content (`src/services/email.js`). IAM checks it as `ses:SendEmail`. The Service
  Authorization Reference lists that operation under `ses:SendEmail`,
  `ses:SendRawEmail` and `ses:SendTemplatedEmail`; the policy allows the two the spec
  names.
  ([SES v2 actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonsimpleemailservicev2.html))
- Why `identity/*` and not only `identity/solomonriseandcare.org`: while the account is
  in the SES sandbox, recipients must be verified identities too, and developers report
  that SES then also checks `ses:SendEmail` against each recipient's identity ARN. A
  policy scoped to the domain identity alone fails with "not authorized ... on resource
  identity/<recipient>". The `ses:FromAddress` condition still limits sending to the
  domain. AWS's IAM page for SES only notes that sandbox restrictions "prevent the
  implementation of some of these policies".
  ([Identity and access management in SES](https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html))
- After SES production access is granted, the resource can be narrowed to
  `arn:aws:ses:ap-southeast-2:366622680836:identity/solomonriseandcare.org`.
  Production access was granted (checked 2026-12-01, `../../docs/infrastructure.md`);
  the narrowing has not been done yet. After it, run block 3 of step (g2) again.
- No configuration-set ARN: the app sends without `ConfigurationSetName`.
- The sandbox behaviour above is reported by developers, not documented by AWS. Step
  (g2) of [`../README.md`](../README.md) tests the statement with the policy simulator
  (domain From address allowed, any other From address denied) and with a real email
  sent by the app.

**`DenyUnusedManagedPolicyExtras`**: an explicit Deny on `aws-marketplace:Subscribe`,
`aws-marketplace:Unsubscribe`, `aws-marketplace:ViewSubscriptions`,
`bedrock:InvokeModel` and `bedrock:ListFoundationModels`, on every resource. An
explicit Deny wins over any Allow, so it removes these actions from the managed policy
below without editing or copying that policy. See the note.

## Note on the managed policy

Version 9 of `AWSElasticBeanstalkWebTier` (edited 29 April 2026) also allows
`bedrock:InvokeModel` on Anthropic and Amazon Nova models, `bedrock:ListFoundationModels`,
and three `aws-marketplace` subscription actions on every resource, for Beanstalk's AI
environment analysis. The app uses none of them. If the app had a remote code execution
bug, an attacker holding the instance credentials could subscribe the account to paid
Marketplace products or run Bedrock models at SRCA's cost.

The spec names the managed policy, so it stays attached, and the inline policy's
`DenyUnusedManagedPolicyExtras` statement takes those actions away. The cost: Beanstalk's
AI environment analysis, which runs on the instances, cannot work in this environment.
Nobody uses it. Step (d) shows `explicitDeny` for both kinds of action in the policy
simulator.

The managed policy's other statements stay as AWS wrote them: S3 access to
`elasticbeanstalk-*` buckets, CloudWatch Logs under `/aws/elasticbeanstalk*`, X-Ray,
Beanstalk health reports, and two read-only Beanstalk calls. A stricter option is a
customer managed copy with only the `BucketAccess`, `CloudWatchLogsAccess` and
`ElasticBeanstalkHealthAccess` statements; it would not follow AWS's future changes to
the managed policy.
([Policy document](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AWSElasticBeanstalkWebTier.html))
