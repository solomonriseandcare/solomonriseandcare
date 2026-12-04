// The phase 9 documents of build spec §20 and §18 ("IS 404 PDF content"): the AI plan,
// build-configure-buy, the AI use disclosure, the architecture, the runbook, costs and
// the account inventory, plus the infra/ and twa/ guides they point to.
// These are plain file checks (no database). They pin down what the spec asks each
// document to contain, keep the figures the documents quote in step with their sources
// (infra/vpc.yaml, docs/COSTS.md, the email templates), and stop placeholders from
// slipping in: the only blanks allowed are the marked "[TEAM RESEARCH: …]" and
// "[TEAM TO FILL]" spaces.

// Unlike the other files here, this one starts no app and makes no database: it only
// reads files from the repository, so it runs in well under a second. A failure here
// means a document drifted from its source (a cost, a subnet range, a security group
// id, an email template's words) or lost a section the grading spec requires. Fix the
// document, or, if the change was on purpose, update the test and record why in
// docs/DECISIONS.md. Note that docs/RUNBOOK.md and infra/ are checked here, so an edit
// to them can turn this file red.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// The documents this workstream owns.
const DOCS = [
  'docs/AI_PLAN.md',
  'docs/BUILD_CONFIGURE_BUY.md',
  'docs/AI_USE_DISCLOSURE.md',
  'docs/ARCHITECTURE.md',
  'docs/RUNBOOK.md',
  'docs/COSTS.md',
  'docs/infrastructure.md',
  'infra/README.md',
  'infra/DB_INIT.md',
  'infra/iam/README.md',
  'twa/README.md',
];

/** Text of one `## Heading` section (up to the next heading of the same or higher level). */
// Fails the test (through assert) when the heading is missing, so calling it alone is
// enough to prove a section exists.
function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^#{2,3} /.test(l) && l.replace(/^#+ /, '').trim() === heading);
  assert.notEqual(start, -1, `missing section "${heading}"`);
  const level = lines[start].match(/^#+/)[0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => {
    const m = l.match(/^(#+) /);
    return m && m[1].length <= level;
  });
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/** The text with every run of white space (line breaks and list indents included) as one space. */
const flat = (text) => text.replace(/\s+/g, ' ');

/** Body of every ```mermaid fenced block. */
function mermaidBlocks(text) {
  return [...text.matchAll(/^```mermaid\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
}

// Each required document exists and is more than a stub.
describe('every document exists', () => {
  for (const rel of [...DOCS, 'infra/iam/srca-eb-ec2-role-policy.json', 'infra/iam/ec2-trust-policy.json', 'infra/vpc.yaml']) {
    test(rel, () => {
      assert.ok(existsSync(path.join(ROOT, rel)), `${rel} is missing`);
      assert.ok(read(rel).trim().length > (rel.endsWith('.json') ? 100 : 500), `${rel} is (nearly) empty`);
    });
  }

  test('the IAM policies are valid JSON', () => {
    for (const rel of ['infra/iam/srca-eb-ec2-role-policy.json', 'infra/iam/ec2-trust-policy.json']) {
      assert.doesNotThrow(() => JSON.parse(read(rel)), rel);
    }
  });
});

// Placeholders are allowed only in the two marked forms, so a reader (or grader) can
// see at once what the team still has to research; stray TODOs are not. Relative
// links between documents must point at files that exist.
describe('no placeholders except the marked spaces', () => {
  // "[TEAM RESEARCH: what to find]" and "[TEAM TO FILL]" / "[TEAM TO FILL: hint]" are the
  // only blanks allowed. A marker may wrap onto the next line, but must close.
  const MARKER = /\[TEAM (?:RESEARCH|TO FILL)(?:: [^\]]+)?\]/g;

  for (const rel of DOCS) {
    test(rel, () => {
      const text = read(rel);
      for (const word of ['TODO', 'TBD', 'FIXME', 'Lorem ipsum']) {
        assert.doesNotMatch(text, new RegExp(`\\b${word}\\b`), `${rel} contains "${word}"`);
      }
      const opened = (text.match(/\[TEAM/g) ?? []).length;
      const wellFormed = (text.match(MARKER) ?? []).length;
      assert.equal(wellFormed, opened, `${rel} has a "[TEAM" marker that is not "[TEAM RESEARCH: …]" or "[TEAM TO FILL…]"`);
    });
  }

  test('the research spaces are where the spec asks for them', () => {
    assert.match(read('docs/BUILD_CONFIGURE_BUY.md'), /\[TEAM RESEARCH: /);
    assert.match(read('docs/AI_PLAN.md'), /\[TEAM RESEARCH: /);
    assert.match(read('docs/AI_USE_DISCLOSURE.md'), /\[TEAM TO FILL\]/);
  });

  test('relative links in the documents point at files that exist', () => {
    for (const rel of DOCS) {
      const dir = path.dirname(path.join(ROOT, rel));
      for (const [, target] of read(rel).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const file = target.split('#')[0];
        assert.ok(existsSync(path.join(dir, file)), `${rel} links to ${target}, which does not exist`);
      }
    }
  });
});

describe('docs/AI_PLAN.md (§20)', () => {
  const text = read('docs/AI_PLAN.md');

  // The final polish (2026-12-02) built Feature 3 as the quarterly report with the Claude
  // API (DECISIONS §124); triage and draft replies stay deferred. Changed on purpose.
  test('says Feature 3 is built with the Claude API and the other two are deferred, not built', () => {
    assert.match(text, /Feature 3 is built/);
    assert.match(text, /Features 1 and 2 are deferred, not built/);
    assert.match(text, /DECISIONS\.md` §1/);
    assert.match(text, /DECISIONS\.md`\s+§124/);
    assert.match(text, /`claude-opus-5-5`/);
    assert.match(text, /works with the key unset/);
    // Bedrock was the first proposal; its deny stays in the instance role.
    assert.match(text, /bedrock:InvokeModel/);
    assert.match(text, /the deny stays/);
  });

  test('the built feature sends public-safe facts only, without names, and a person approves', () => {
    const donor = flat(section(text, 'Feature 3: Donor updates from approved field data'));
    assert.match(donor, /\*\*Built\*\*/);
    assert.match(donor, /public-safe\.js/);
    assert.match(donor, /without names/);
    assert.match(donor, /<facts>/);
    assert.match(donor, /fresh sign-in code/);
  });

  test('names the three features', () => {
    assert.match(text, /^## Feature 1: Inquiry triage$/m);
    assert.match(text, /^## Feature 2: Draft replies$/m);
    assert.match(text, /^## Feature 3: Donor updates from approved field data$/m);
  });

  test('triage covers type, pillar, likely value, spam and suggested owner, with logged overrides', () => {
    const triage = section(text, 'Feature 1: Inquiry triage');
    for (const word of ['Type', 'Pillars', 'Likely value', 'Spam', 'Suggested owner']) {
      assert.match(triage, new RegExp(`\\| ${word} \\|`), `triage table lacks ${word}`);
    }
    assert.match(triage, /ai\.triage_override/);
    assert.match(triage, /audit/);
  });

  test('donor updates link every figure to its source entries', () => {
    const donor = section(text, 'Feature 3: Donor updates from approved field data');
    assert.match(donor, /v_public_metric_entries/);
    assert.match(donor, /source entr/);
  });

  test('covers approval, beneficiary data, photos, the service, its data, cost and outages', () => {
    assert.match(text, /A person approves before anything leaves SRCA/);
    assert.match(text, /No beneficiary data is sent/);
    assert.match(text, /No photos are sent/);
    assert.match(text, /^## Proposed service$/m);
    assert.match(text, /^### Monthly cost$/m);
    // Each feature says what it sends and what happens when the service is down.
    for (const feature of ['Feature 1: Inquiry triage', 'Feature 2: Draft replies', 'Feature 3: Donor updates from approved field data']) {
      const body = section(text, feature);
      assert.match(body, /When the service is down/, `${feature}: outage behaviour`);
      assert.match(body, /\*\*(Data sent|Not sent)/, `${feature}: data sent`);
    }
  });

  test('has the 30-inquiry accuracy test: sample, labels, metrics, pass marks, who scores', () => {
    const plan = section(text, 'The 30-inquiry accuracy test');
    assert.match(plan, /\*\*Sample\.\*\* 30 inquiries/);
    // The sample table adds up to 30.
    const counts = [...plan.matchAll(/^\|[^|]+\|\s*(?:3 each, )?(\d+)\s*\|$/gm)].map((m) => Number(m[1]));
    assert.equal(counts.reduce((a, b) => a + b, 0), 30, `sample groups add up to ${counts.join(' + ')}`);
    for (const heading of ['**Labels.**', '**Metrics and proposed pass marks**', '**Who scores.**']) {
      assert.ok(plan.includes(heading), `missing ${heading}`);
    }
    assert.match(plan, /\| Pass \|/);
  });
});

describe('docs/BUILD_CONFIGURE_BUY.md (§20)', () => {
  const text = read('docs/BUILD_CONFIGURE_BUY.md');

  test('compares build, configure and buy for the CRM, site management and email', () => {
    for (const area of ['The CRM', 'Site management', 'Email']) {
      const body = section(text, area);
      assert.match(body, /\| \| Build[^|]*\| Configure[^|]*\| Buy[^|]*\|/, `${area}: comparison table`);
      for (const row of ['Monthly cost', 'Fit', 'Maintainability']) {
        assert.match(body, new RegExp(`^\\| ${row} \\|`, 'm'), `${area}: ${row} row`);
      }
    }
  });

  test('recommends one option, justified on cost, fit and maintainability', () => {
    const rec = section(text, 'Recommendation');
    for (const word of ['**Cost.**', '**Fit.**', '**Maintainability.**']) assert.ok(rec.includes(word), word);
  });

  test('says the budget is unknown and quotes docs/COSTS.md correctly', () => {
    assert.match(text, /SRCA's budget is not known/);
    const costs = read('docs/COSTS.md');
    const summary = section(costs, 'Summary');
    const row = (name) => Number(summary.match(new RegExp(`^\\| ${name} \\| \\*\\*(\\d+)\\*\\*`, 'm'))[1]);
    assert.ok(text.includes(`US$${row('Low')} to US$${row('High')} a month`), 'the AWS range differs from docs/COSTS.md');
    assert.ok(text.includes(`US$${row('Typical')}`), 'the typical month differs from docs/COSTS.md');
  });
});

describe('docs/AI_USE_DISCLOSURE.md (§20)', () => {
  const text = read('docs/AI_USE_DISCLOSURE.md');

  test('is a template for what AI was used for and what the team did', () => {
    assert.match(text, /template/i);
    assert.match(text, /\| Area \| What AI was used for \| What the team did itself \|/);
    assert.match(text, /^## 6\. Statement$/m);
  });
});

// The diagram and tables are checked against infra/vpc.yaml and docs/infrastructure.md,
// so the address ranges and security group ids in the architecture can never quietly
// differ from what was deployed.
describe('docs/ARCHITECTURE.md (§18, §20)', () => {
  const text = read('docs/ARCHITECTURE.md');
  const [diagram] = mermaidBlocks(text);

  test('has one Mermaid flowchart whose subgraphs are all closed', () => {
    assert.ok(diagram, 'no ```mermaid block');
    assert.match(diagram, /^flowchart /);
    const opened = (diagram.match(/^\s*subgraph /gm) ?? []).length;
    const closed = (diagram.match(/^\s*end\s*$/gm) ?? []).length;
    assert.equal(closed, opened, 'every subgraph needs its own "end"');
  });

  test('the diagram names the ALB, RDS, EC2, both AZs, all four subnets and the security groups', () => {
    assert.match(diagram, /Availability Zone 1|ap-southeast-2a/);
    assert.match(diagram, /Availability Zone 2|ap-southeast-2b/);
    for (const word of ['Application Load Balancer', 'RDS', 'EC2', 'Public subnet', 'Private subnet', 'alb-sg', 'app-sg', 'db-sg', 'cloudshell-sg', 'Internet gateway',
      'Secrets Manager', 'SES', 'CloudWatch Logs', 'ACM', 'Cloudflare']) {
      assert.ok(diagram.includes(word), `diagram lacks ${word}`);
    }
    assert.match(diagram, /NAT gateway: Not built/);
  });

  test('the address ranges are the ones infra/vpc.yaml creates', () => {
    const yaml = read('infra/vpc.yaml');
    const vpcCidr = yaml.match(/VpcCidr:\s*\n\s*Type: String\s*\n\s*Default: (\S+)/)[1];
    const [a, b] = vpcCidr.split('.');
    assert.ok(diagram.includes(vpcCidr), `diagram lacks the VPC range ${vpcCidr}`);
    // Each subnet is !Select [n, !Cidr [VpcCidr, 12, 8]]: the n-th /24 of the /16.
    const subnets = {};
    for (const m of yaml.matchAll(/^ {2}(\w+Subnet\d):\n[\s\S]*?CidrBlock: !Select \[(\d+), !Cidr/gm)) {
      subnets[m[1]] = `${a}.${b}.${m[2]}.0/24`;
    }
    assert.deepEqual(Object.keys(subnets).sort(), ['PrivateSubnet1', 'PrivateSubnet2', 'PublicSubnet1', 'PublicSubnet2']);
    for (const [name, cidr] of Object.entries(subnets)) {
      const label = name.replace(/^(Public|Private)Subnet(\d)$/, (_, kind, n) => `srca-prod-${kind.toLowerCase()}-${n}, ${cidr}`);
      assert.ok(diagram.includes(label), `diagram lacks "${label}"`);
    }
  });

  test('the four security groups carry the IDs docs/infrastructure.md records', () => {
    const row = read('docs/infrastructure.md').split('\n').find((l) => l.startsWith('| Security groups |'));
    assert.ok(row, 'docs/infrastructure.md has no "Security groups" row');
    for (const name of ['alb-sg', 'app-sg', 'db-sg', 'cloudshell-sg']) {
      const id = row.match(new RegExp(`${name} \x60(sg-[0-9a-f]+)\x60`))?.[1];
      assert.ok(id, `docs/infrastructure.md gives no ID for ${name}`);
      assert.match(text, new RegExp(`\\| \x60${name}\x60 \\| \x60${id}\x60 \\|`), `ARCHITECTURE.md: ${name} should be ${id}`);
    }
  });

  test('describes the traffic flow from the internet to the database, and the app', () => {
    const flow = flat(section(text, 'Traffic flow, from the internet to the database'));
    for (const word of ['Cloudflare', 'load balancer', 'nginx', '301', 'Node.js', 'port 5432']) {
      assert.ok(flow.includes(word), `traffic flow lacks ${word}`);
    }
    assert.match(section(text, 'Application architecture'), /Express/);
    assert.match(section(text, 'Not built'), /NAT gateway/);
  });
});

// The operations guide: every topic §20 asks for, the IS 404 CloudShell commands
// character for character, the launch checklist and the email-authentication record.
describe('docs/RUNBOOK.md (§20, §18)', () => {
  const text = read('docs/RUNBOOK.md');

  test('covers every §20 topic', () => {
    for (const heading of ['Deploy and roll back', 'The restore test', 'Rotating secrets (then restart the app servers)',
      'A lost phone', 'A consent withdrawal', 'Health checks', 'Troubleshooting', 'The SES sandbox',
      'Handing the accounts and the domain over to SRCA', 'CloudShell commands for the IS 404 PDF']) {
      section(text, heading);
    }
  });

  test('contains the two IS 404 CloudShell commands verbatim (§20)', () => {
    // Copied character for character from build spec §20.
    const SUBNETS =
      'aws ec2 describe-subnets   --filters "Name=vpc-id,Values=$VPC_ID"   --query "Subnets[*].{Name:Tags[?Key==\'Name\']|[0].Value,SubnetId:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,State:State}"   --output table';
    const VPCS = [
      'aws ec2 describe-vpcs \\',
      '  --vpc-ids "$VPC_ID" \\',
      "  --query 'Vpcs[0].{VpcId:VpcId,IsDefault:IsDefault,PrimaryIPv4:CidrBlock,AssociatedIPv4CIDRs:CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock}' \\",
      '  --output json',
    ].join('\n');
    const block = ['VPC_ID="vpc-REPLACE_ME"', '', SUBNETS, '', VPCS].join('\n');
    assert.ok(text.includes(block), 'RUNBOOK lacks the IS 404 commands exactly as §20 gives them');
    // infra/README.md step (i) runs the same two commands.
    const infra = read('infra/README.md');
    assert.ok(infra.includes(SUBNETS) && infra.includes(VPCS), 'infra/README.md step (i) lacks the commands');
  });

  test('the post-deploy check names db.ok, the protocol and the client address', () => {
    const check = flat(section(text, 'Post-deploy check'));
    for (const word of ['/api/health/deep', '`db.ok`', '`true`', '`client.protocol`', '"https"', '`client.ip`', '10.42.x.x', 'smoke']) {
      assert.ok(check.includes(word), `post-deploy check lacks ${word}`);
    }
  });

  test('the launch checklist has every launch step', () => {
    const launch = flat(section(text, 'Launch checklist'));
    for (const word of ['Point the apex at the environment', 'step (h)', 'PUBLIC_BASE_URL', 'Replace the preview record', '/unsubscribe/*',
      'Show example data on the website', 'require_mfa_for_field', 'privacy policy', 'accessibility statement',
      'headcount', "SRCA's public numbers", 'srca-prod-dbinit-endpoints', 'srca-prod-dbinit-366622680836',
      'Rebuild the Android app for the real domain', 'Deploy the release build', 'smoke and performance checks']) {
      assert.ok(launch.includes(word), `launch checklist lacks "${word}"`);
    }
    // Every launch step is a checkbox.
    assert.ok((section(text, 'Launch checklist').match(/^- \[ \] /gm) ?? []).length >= 14);
  });

  test('the email paragraph to add by hand is word for word the template default', () => {
    const launch = section(text, 'Launch checklist');
    const paragraph = launch.match(/`(Each email we send you has a new link[^`]+)`/)[1];
    const emails = read('src/content/pages/emails.js');
    assert.ok(emails.includes(`'${paragraph}'`), 'the paragraph differs from src/content/pages/emails.js');
  });

  test('the hand-over checklist covers every account', () => {
    const handover = section(text, 'Handing the accounts and the domain over to SRCA');
    for (const account of ['AWS account', 'Domain registration', 'Cloudflare', 'Google Workspace', 'GitHub',
      'Google Play Console', 'Password manager']) {
      assert.match(handover, new RegExp(`^- \\[[ x]\\] \\*\\*${account}`, 'm'), `hand-over checklist lacks ${account}`);
    }
  });

  test('records SPF, DKIM and DMARC with a date, p=none and how to tighten it', () => {
    const mail = flat(section(text, 'Email authentication (SPF, DKIM and DMARC)'));
    assert.match(mail, /\*\*Checked 2026-12-01\*\*/);
    for (const word of ['v=spf1 include:amazonses.com ~all', 'feedback-smtp.ap-southeast-2.amazonses.com',
      '._domainkey', 'dkim.amazonses.com', 'p=none', 'p=quarantine', 'p=reject']) {
      assert.ok(mail.includes(word), `email authentication lacks ${word}`);
    }
  });
});

describe('costs and accounts', () => {
  test('docs/COSTS.md says the budget is unknown and lists the costs outside AWS', () => {
    const outside = section(read('docs/COSTS.md'), "SRCA's budget and costs outside AWS");
    assert.match(outside, /\*\*SRCA's budget is not known\.\*\*/);
    assert.match(outside, /Google Workspace[\s\S]*US\$7 a month[\s\S]*US\$0/);
    assert.match(outside, /Google Play Console \| US\$25 once/);
    assert.match(outside, /\| Domain registration[^\n]*\[TEAM RESEARCH: /);
    assert.match(outside, /\| Cloudflare \| \[TEAM RESEARCH: /);
  });

  test('docs/infrastructure.md lists every account, with blanks marked', () => {
    const inventory = section(read('docs/infrastructure.md'), 'Account inventory');
    for (const account of ['Google Workspace', 'AWS (management account', 'AWS (project account', 'GitHub',
      'Cloudflare', 'Domain registrar', 'Google Play Console', 'Password manager']) {
      assert.match(inventory, new RegExp(`^\\| ${account.replace(/[()]/g, '\\$&')}`, 'm'), `inventory lacks ${account}`);
    }
    // No silently empty cell: every row has five filled cells.
    for (const row of inventory.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Service'))) {
      const cells = row.split('|').slice(1, -1).map((c) => c.trim());
      assert.equal(cells.length, 5, row);
      for (const cell of cells) assert.notEqual(cell, '', `empty cell in: ${row}`);
    }
  });
});

describe('infra/README.md "What is not verified"', () => {
  const notVerified = section(read('infra/README.md'), 'What is not verified');

  test('no longer claims nothing has run against AWS', () => {
    assert.doesNotMatch(notVerified, /Nothing in this file has been run against AWS/);
    assert.match(notVerified, /2026-12-01/);
    assert.match(notVerified, /docs\/infrastructure\.md/);
  });

  test('keeps the items that are still unverified', () => {
    assert.match(notVerified, /restore test \(n\)/);
    assert.match(notVerified, /option 2/);
    assert.match(notVerified, /Step \(h\) for the apex/);
  });
});

// The final polish's docs (FINAL_POLISH_PROMPT R16, R36, R38, R50, R52; DECISIONS §101 on).
// The final polish's documents. The DECISIONS test expects exactly §101 to §166: adding
// §167 makes it fail on purpose, so whoever adds a decision also updates its count and
// the comment above it.
describe('the final polish documents', () => {
  const guide = read('docs/ADMIN_GUIDE.md');
  const decisions = read('docs/DECISIONS.md');
  const threat = read('docs/THREAT_MODEL.md');
  const status = read('docs/REQUIREMENTS_STATUS.md');
  const readme = read('README.md');

  // §101-§138 are the polish's, §139 the build session's review fixes on main, §140 on
  // integration's (§148 the quarterly report's late decisions, §149 the final review's
  // changes, §150 Julian's approval of the open calls, §151 the field app's name, §152
  // Reports and documents as a section of Accountability, §153 example projects without
  // their label, §154 Our impact's pages of 12, §155 its count line saying the page and
  // never a number of projects, §156 each check-in's own indicators, §157 how a new
  // indicator counts, §158 each project's On website switch, §159 checkbox-only check-in
  // indicators and the inline new indicator, §160 indicator adjustments and field
  // removals, Julian 2026-12-03; §161 the review fixes to §160; overnight 2026-12-04: §162
  // the field app's To do, check-ins and extra entries, §163 photos on the Data screen and in
  // the Website editor, §164 the remembered Off website choice and picker fixes, §165 the
  // project page's late form parser and the last below-0 minors; §166 the judges' login
  // without a sign-in code, MFA_EXEMPT_EMAILS):
  // one run, in order, no gap.
  test('DECISIONS runs from §101 to §166 without a gap', () => {
    const numbers = [...decisions.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1]));
    const polish = numbers.filter((n) => n >= 101);
    assert.deepEqual(polish, Array.from({ length: 66 }, (_, i) => 101 + i));
  });

  test('R16: the Admin guide says how bounces, complaints and unsubscribe replies are handled', () => {
    const body = flat(section(guide, 'Bounces, complaints and unsubscribe replies'));
    assert.match(body, /\*\*Stop news\*\*/);
    assert.match(body, /\*\*Record an unsubscribe request\*\*/);
    assert.match(body, /within 2 days/);
  });

  test('R38: the Admin guide’s "Signing in" names admin.solomonriseandcare.org', () => {
    assert.match(section(guide, 'Signing in'), /admin\.solomonriseandcare\.org/);
  });

  test('R36: the README names both external APIs, with what each sends and receives', () => {
    const outside = flat(section(readme, 'Outside services (and the IS 403 external API)'));
    assert.match(outside, /\*\*Nager\.Date\*\*/);
    assert.match(outside, /\*\*Claude API\*\*/);
    assert.match(outside, /\| What the app sends \| What comes back \|/);
    assert.match(outside, /Tests and local servers never reach any of these/);
  });

  test('R51: the README has the parts an outsider needs, and no password', () => {
    for (const heading of ['What the system does', 'Who uses it, and the roles', 'How the pieces fit',
      'Quick start on a fresh laptop', 'Running the tests', 'A map of the folders', 'Where the other documents are',
      'Deploys, in outline', 'Security and privacy, in one section', 'Who to contact']) {
      section(readme, heading);
    }
    assert.match(section(readme, 'Quick start on a fresh laptop'), /npm run create-admin/);
    assert.doesNotMatch(readme, /password_hash|\$2[aby]\$/);
  });

  test('R50: the stale sentences are gone', () => {
    assert.doesNotMatch(readme, /before or after the deploy/);
    assert.doesNotMatch(readme, /runs a build from before phase 9/);
    assert.doesNotMatch(threat, /has not yet been run on AWS/);
    assert.doesNotMatch(threat, /Until the restore test has run/);
    assert.doesNotMatch(read('docs/TRUST.md'), /has not yet been run on AWS/);
    assert.doesNotMatch(read('docs/CONVENTIONS.md'), /parseRecordFilters\(query\)/);
    const stillOpen = section(read('docs/PERFORMANCE.md'), 'Still open');
    assert.doesNotMatch(stillOpen, /is the next step for those pages/);
    assert.doesNotMatch(stillOpen, /\*\*The sign-in pages and the pin editor link the plain/);
  });

  test('R50: DECISIONS records each item left unbuilt with its reason', () => {
    const saved = flat(section(decisions, '127. Everything saved for later: built now, or recorded with its reason (call 24)'));
    for (const [item, reason] of [
      ["Trusting Cloudflare's address ranges", /DNS-only for the graded run/],
      ['Home video', /needs SRCA's own footage/],
      ['Protomaps basemap', /large outside download/],
      ['Pijin sign-in pages', /reviewed/],
      ["The browser's tile cache", /cannot clear/],
    ]) {
      assert.ok(saved.includes(`**${item}`), `§127 lacks ${item}`);
      assert.match(saved, reason, `§127 lacks the reason for ${item}`);
    }
  });

  test('R52: REQUIREMENTS_STATUS says what changed on purpose and cites §101 on', () => {
    const rowOf = (first) => {
      const row = status.split('\n').find((l) => l.startsWith(`| ${first} |`));
      assert.ok(row, `no row "${first}"`);
      return row;
    };
    const cites = (row) => [...row.matchAll(/§(\d+)/g)].some((m) => Number(m[1]) >= 101 && Number(m[1]) <= 138);
    for (const first of ['Review before publishing', 'RBAC']) {
      const row = rowOf(first);
      assert.ok(cites(row), `${first} cites no section from §101`);
      assert.match(row, /on purpose/, `${first} does not say the change is on purpose`);
      assert.match(row, /§21\.1 #4/);
    }
    for (const first of [
      'AI features',
      'Owner; contacts (add, edit, remove, main contact); inquiries with form answers, source page and project; timeline',
      'Mark inquiry as spam / not spam; spam never deleted',
      'Contacts with several emails and merge (brief §2.5)',
      'Applications list with filters by problem and status',
      'Open problems: title, summary, details, pillar, skills wanted, funding available, open and close dates, status',
    ]) {
      assert.ok(cites(rowOf(first)), `"${first}" cites no section from §101`);
    }
    assert.match(rowOf('Mark inquiry as spam / not spam; spam never deleted'), /still never deleted/);
  });

  test('R52: THREAT_MODEL covers the AI threats, the unsubscribe exemption, self-approval and example projects', () => {
    const ai = flat(section(threat, 'AI threats'));
    for (const word of ['Prompt injection', 'Data minimisation', 'Key handling', 'Spend limits', 'a person edits and approves every send']) {
      assert.ok(ai.includes(word), `AI threats lack "${word}"`);
    }
    const email = flat(section(threat, 'Email out: unsubscribe links and the one CSRF exemption'));
    assert.match(email, /single CSRF exemption/);
    assert.match(email, /List-Unsubscribe=One-Click/);
    assert.match(email, /Rate limit on failures only/);
    assert.match(threat, /field_reports_self_approval_admin_only/);
    assert.match(threat, /Example projects on the live site/);
    assert.match(threat, /No social media scripts/);
  });

  // The privacy page's words are the email lane's (src/content/pages/privacy.js, R15) and
  // docs/PRIVACY_POLICY.md's "Policy text" must equal them word for word
  // (tests/api/public-pages.test.js); both name Anthropic (checked at integration).
  const privacyPage = read('src/content/pages/privacy.js');
  test('R52: the privacy policy and the privacy page name Anthropic', () => {
    assert.match(privacyPage, /Anthropic/);
    assert.match(read('docs/PRIVACY_POLICY.md'), /Anthropic/);
  });

  // Integration review (2026-12-03). The forms list an example project only while
  // show_example_data is on (local seeds; crm.js publicProjects), so the label switch
  // (§153) never puts one there; and since §152 Reports and documents is a section of
  // Accountability, which shows none of the three figures.
  test('§152, §153: the guide and the README say where example projects and the figures show', () => {
    const projects = flat(section(guide, 'Projects on the website'));
    assert.match(projects, /are never offered on Donate or the forms/);
    assert.doesNotMatch(projects, /listed with the other projects on the forms/);
    assert.doesNotMatch(flat(readme), /figures on Home, Our impact and Reports and documents/);
    assert.match(flat(readme), /so the figures on Home and Our impact stay at 0/);
  });
});
