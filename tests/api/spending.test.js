// Spending & traffic (brief 2.10; brief §5.3 "the cost page when Cost Explorer isn't
// connected"): the page reads only the copy in aws_cost_cache, says "Not connected yet"
// until a copy has worked, never shows AWS's own error text (it names the account and
// role), and an admin's Check now asks AWS at most once an hour. AWS is never called:
// the test seam stands in for Cost Explorer.
//
// How it works: a daily job (costs.fetch, 06:00 UTC) asks AWS Cost Explorer for six
// months of costs by service and copies the answer into aws_cost_cache; every try is
// logged in aws_cost_fetches. The page only ever reads the copy, so opening it costs
// nothing and never waits on AWS.
// Set-up: one app and database, an admin and a viewer session. seam() installs a fake
// getCostAndUsage through costs.setCostExplorerForTests and counts its calls, so each
// test decides what "AWS" answers (a six-month table, AccessDenied, throttling, a
// timeout) and can prove how many calls were made. Both cost tables are emptied
// before each test.

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const costs = await import('../../src/services/costs.js');
const { loadJobs, listJobs } = await import('../../src/jobs.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const admin = await session(['admin']);
const viewer = await session(['viewer']);

const page = (who = admin) => request.get('/admin/spending').set('Cookie', who.cookie);
const checkNow = (who = admin) => request.post('/admin/spending/check').set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);

const NOW = new Date();
const pad = (n) => String(n).padStart(2, '0');
const monthStart = (offset) => {
  const d = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + offset, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`;
};

// A Cost Explorer answer shaped like the real one: one result per month, one group
// per service, amounts as strings; the current month is marked Estimated.
/** Six months of Cost Explorer answers; the current month is estimated. */
function sixMonths({ drop = [] } = {}) {
  const services = [
    ['Amazon Relational Database Service', '14.50'],
    ['Amazon Elastic Load Balancing', '9.10'],
    ['Amazon Elastic Compute Cloud - Compute', '12.00'],
    ['EC2 - Other', '3.00'],
    ['Amazon Simple Storage Service', '0.40'],
    ['Amazon Simple Email Service', '0.10'],
    ['AmazonCloudWatch', '1.20'],
    ['AWS Secrets Manager', '0.80'],
    ['Tax', '0.50'],
    ['AWS Key Management Service', '0'],
  ].filter(([name]) => !drop.includes(name));
  const ResultsByTime = [];
  for (let i = 5; i >= 0; i -= 1) {
    ResultsByTime.push({
      TimePeriod: { Start: monthStart(-i), End: monthStart(-i + 1) },
      Estimated: i === 0,
      Groups: services.map(([name, amount]) => ({ Keys: [name], Metrics: { UnblendedCost: { Amount: amount, Unit: 'USD' } } })),
    });
  }
  return { ResultsByTime };
}

// The real error text names the AWS account and role (an ARN); the tests check it
// never reaches the database detail or the page.
const accessDenied = () =>
  Object.assign(new Error('User: arn:aws:sts::366622680836:assumed-role/srca-eb-ec2-role/i-0 is not authorized to perform: ce:GetCostAndUsage'), {
    name: 'AccessDeniedException',
    $metadata: { httpStatusCode: 400 },
  });

let calls = 0;
function seam(fn, enabled = true) {
  calls = 0;
  costs.setCostExplorerForTests({
    enabled,
    getCostAndUsage: async (input) => {
      calls += 1;
      return fn(input);
    },
  });
}

beforeEach(async () => {
  await db('aws_cost_cache').del();
  await db('aws_cost_fetches').del();
  costs.setCostExplorerForTests();
});
after(() => costs.setCostExplorerForTests());

// Before any copy has worked the page says "Not connected yet" and explains why in
// plain words, without calling AWS itself.
describe('not connected', () => {
  test('never fetched: the page says so and does not call AWS', async () => {
    seam(() => assert.fail('the page must never call AWS'));
    const res = await page().expect(200);
    assert.match(res.text, /Not connected yet/);
    assert.match(res.text, /Cloudflare \(the domain’s DNS\) is on the free plan: \$0\./);
    assert.doesNotMatch(res.text, /\sstyle=/, 'no style attributes (CSP)');
    assert.doesNotMatch(res.text, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts');
    assert.equal(calls, 0);
    assert.match(res.text, /Check now/, 'an admin may check while not connected');
  });

  test('AccessDenied: recorded as not connected, nothing cached, no ARN shown', async () => {
    seam(() => {
      throw accessDenied();
    });
    const out = await costs.refreshAwsCosts();
    assert.equal(out.outcome, 'not_connected');
    assert.equal(calls, 1);
    const fetches = await db('aws_cost_fetches').select('kind', 'outcome', 'detail');
    assert.equal(fetches.length, 1);
    assert.equal(fetches[0].kind, 'scheduled');
    assert.equal(fetches[0].outcome, 'not_connected');
    assert.doesNotMatch(fetches[0].detail, /arn:|366622680836/);
    assert.equal((await db('aws_cost_cache').count({ n: '*' }).first()).n, 0);
    const res = await page().expect(200);
    assert.match(res.text, /Not connected yet/);
    assert.match(res.text, /isn(’|&#39;|')t allowed to read costs yet/);
    assert.doesNotMatch(res.text, /arn:/);
  });

  test('no credentials is not connected; throttling is a failure and the page still works', async () => {
    seam(() => {
      throw Object.assign(new Error('Could not load credentials from any providers'), { name: 'CredentialsProviderError' });
    });
    assert.equal((await costs.refreshAwsCosts()).outcome, 'not_connected');
    seam(() => {
      throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException', $metadata: { httpStatusCode: 400 } });
    });
    assert.equal((await costs.refreshAwsCosts()).outcome, 'failed');
    const res = await page().expect(200);
    assert.match(res.text, /Not connected yet/);
  });

  test('switched off: nothing is called or written, and the page says why', async () => {
    seam(() => assert.fail('switched off'), false);
    assert.deepEqual(await costs.refreshAwsCosts(), { outcome: 'off' });
    assert.equal(calls, 0);
    assert.equal((await db('aws_cost_fetches').count({ n: '*' }).first()).n, 0);
    const res = await page().expect(200);
    assert.match(res.text, /Not connected yet/);
    assert.match(res.text, /switched off on this server/);
    assert.doesNotMatch(res.text, /Check now/);
  });
});

// With a working copy: the services are grouped into plain categories, the month to
// date and a linear estimate are shown against the $70 budget, and concurrent checks
// share one AWS call.
describe('connected', () => {
  test('costs are copied, grouped into plain categories, with the estimate and the budget', async () => {
    seam(() => sixMonths());
    assert.deepEqual(await costs.refreshAwsCosts({ now: NOW }), { outcome: 'ok', rows: 54 });
    assert.equal(calls, 1);
    const current = await db('aws_cost_cache').where('month', monthStart(0)).select('service', 'is_estimated');
    assert.equal(current.length, 9, 'zero amounts are left out');
    assert.ok(current.every((r) => r.is_estimated));

    const model = await costs.costPage({ now: NOW });
    assert.equal(model.state, 'connected');
    assert.equal(model.current.monthToDate, 41.6);
    const cat = Object.fromEntries(model.current.categories.map((c) => [c.label, c.amount]));
    assert.deepEqual(cat, { 'Web servers': 15, Database: 14.5, 'Load balancer': 9.1, 'File storage': 0.4, Email: 0.1, Monitoring: 1.2, Other: 1.3 });
    assert.equal(model.months.length, 6);
    assert.ok(model.months.every((m) => m.amount === 41.6));

    const res = await page().expect(200);
    assert.match(res.text, /\$41\.60/);
    assert.match(res.text, /budget alert at \$70/);
    assert.match(res.text, /Web servers/);
    assert.match(res.text, /File storage/);
    assert.doesNotMatch(res.text, /Not connected yet/);
    assert.doesNotMatch(res.text, /Check now/, 'fresh costs: no Check now');
    // The "Cost by month" table: six months.
    const table = /<caption class="visually-hidden">Hosting cost by month<\/caption>[\s\S]*?<\/table>/.exec(res.text)?.[0] ?? '';
    assert.equal((table.match(/<tr>/g) ?? []).length, 7, 'heading row + six months');
    assert.doesNotMatch(res.text, /\sstyle=/);
  });

  test('two checks at the same moment make one call to AWS', async () => {
    seam(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return sixMonths();
    });
    const [a, b] = await Promise.all([costs.refreshAwsCosts({ kind: 'manual', now: NOW }), costs.refreshAwsCosts({ kind: 'manual', now: NOW })]);
    assert.equal(calls, 1);
    assert.equal(a.outcome, 'ok');
    assert.deepEqual(a, b);
  });

  test('a second copy replaces the months, so a service that went away is gone', async () => {
    seam(() => sixMonths());
    await costs.refreshAwsCosts({ now: NOW });
    seam(() => sixMonths({ drop: ['Tax'] }));
    await costs.refreshAwsCosts({ now: NOW });
    assert.equal((await db('aws_cost_cache').where('service', 'Tax').count({ n: '*' }).first()).n, 0);
  });

  test('a failed check after a good one keeps the figures and says so', async () => {
    seam(() => sixMonths());
    await costs.refreshAwsCosts({ now: new Date(NOW.getTime() - 3 * 3600_000) });
    seam(() => {
      throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    });
    await costs.refreshAwsCosts({ now: NOW });
    const res = await page().expect(200);
    assert.match(res.text, /\$41\.60/);
    assert.match(res.text, /The last check didn’t work/);
  });

  test('the Dashboard summary, connected and not', async () => {
    let s = await costs.costSummary({ now: NOW });
    assert.equal(s.state, 'off');
    assert.equal(s.monthToDate, null);
    assert.equal(s.budget, 70);
    seam(() => sixMonths());
    await costs.refreshAwsCosts({ now: NOW });
    s = await costs.costSummary({ now: NOW });
    assert.equal(s.state, 'connected');
    assert.equal(s.monthToDate, 41.6);
    assert.ok(s.fetchedAt instanceof Date);
    assert.equal(typeof s.overBudget, 'boolean');
    // The admin shell's Dashboard card shape, with the same figures as this page.
    const d = await costs.dashboardCost({ now: NOW });
    assert.deepEqual(Object.keys(d).sort(), ['asOf', 'budget', 'connected', 'currency', 'estimate', 'monthStart', 'monthToDate']);
    assert.equal(d.connected, true);
    assert.equal(d.monthToDate, s.monthToDate);
    assert.equal(d.estimate, s.estimate ?? s.monthToDate);
    assert.equal(d.monthStart, monthStart(0));
  });
});

// Admins and View only may read the page; only admins may press Check now, which is
// audited and asks AWS at most once an hour (each Cost Explorer call is billed).
describe('who can see it, and Check now', () => {
  test('admin and view-only may open it; editors and field staff may not; visitors sign in', async () => {
    await page(viewer).expect(200);
    const editor = await session(['editor']);
    await page(editor).expect(403);
    const field = await session(['field']);
    await page(field).expect(403);
    const res = await request.get('/admin/spending').expect(303);
    assert.match(res.headers.location, /^\/login\?next=/);
  });

  test('a viewer sees no Check now and may not use it', async () => {
    seam(() => {
      throw accessDenied();
    });
    const res = await page(viewer).expect(200);
    assert.doesNotMatch(res.text, /Check now/);
    await checkNow(viewer).expect(403);
    assert.equal(calls, 0);
  });

  test('an admin checks once; a second check within the hour does not call AWS', async () => {
    seam(() => {
      throw accessDenied();
    });
    const res = await checkNow().expect(303);
    assert.equal(res.headers.location, '/admin/spending');
    assert.equal(calls, 1);
    const audits = await db('audit_log').where({ action: 'data.cost_refresh' }).select('actor_user_id', 'entity_type', 'after');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor_user_id, admin.id);
    assert.equal(audits[0].entity_type, 'aws_costs');
    assert.deepEqual(audits[0].after, { outcome: 'not_connected' });
    const shown = await page().expect(200);
    assert.match(shown.text, /Still not connected/);

    await checkNow().expect(303);
    assert.equal(calls, 1, 'no second call within the hour');
    const again = await page().expect(200);
    assert.match(again.text, /less than an hour ago/);
    assert.doesNotMatch(again.text, /type="submit"[^>]*>Check now/, 'the button waits for the hour');
  });

  test('Check now needs the CSRF token', async () => {
    seam(() => sixMonths());
    await request.post('/admin/spending/check').set('Cookie', admin.cookie).expect(403);
    assert.equal(calls, 0);
  });
});

// The pure rules behind the page: service-to-category mapping, the estimate, the
// exact request sent to AWS and how answers spread over several pages are added up.
describe('the rules', () => {
  test('categoryFor', () => {
    assert.equal(costs.categoryFor('Amazon Elastic Compute Cloud - Compute'), 'web_servers');
    assert.equal(costs.categoryFor('EC2 - Other'), 'web_servers');
    assert.equal(costs.categoryFor('Amazon Relational Database Service'), 'database');
    assert.equal(costs.categoryFor('Elastic Load Balancing'), 'load_balancer');
    assert.equal(costs.categoryFor('Amazon Simple Storage Service'), 'file_storage');
    assert.equal(costs.categoryFor('Amazon Simple Email Service'), 'email');
    assert.equal(costs.categoryFor('AmazonCloudWatch'), 'monitoring');
    assert.equal(costs.categoryFor('Amazon EC2 Container Registry (ECR)'), 'web_servers', 'fallback by pattern');
    assert.equal(costs.categoryFor('AWS Secrets Manager'), 'other');
    assert.equal(costs.categoryFor('Tax'), 'other');
  });

  test('the linear estimate', () => {
    assert.equal(costs.linearEstimate({ monthToDate: 30, daysCovered: 15, daysInMonth: 30 }), 60);
    assert.equal(costs.linearEstimate({ monthToDate: 30, daysCovered: 0, daysInMonth: 30 }), null);
  });

  test('one request: six months, monthly, by service, without credits and refunds', () => {
    const input = costs.costQueryInput(new Date('2026-12-01T05:00:00Z'));
    assert.deepEqual(input.TimePeriod, { Start: '2026-07-01', End: '2026-12-01' });
    assert.equal(input.Granularity, 'MONTHLY');
    assert.deepEqual(input.GroupBy, [{ Type: 'DIMENSION', Key: 'SERVICE' }]);
    assert.deepEqual(input.Filter.Not.Dimensions.Values, ['Credit', 'Refund']);
  });

  test('parseCostResponse skips zeros and adds up a service split across pages', () => {
    const page1 = { ResultsByTime: [{ TimePeriod: { Start: '2026-11-01' }, Groups: [{ Keys: ['Tax'], Metrics: { UnblendedCost: { Amount: '0', Unit: 'USD' } } }, { Keys: ['A'], Metrics: { UnblendedCost: { Amount: '1.5', Unit: 'USD' } } }] }] };
    const page2 = { ResultsByTime: [{ TimePeriod: { Start: '2026-11-01' }, Groups: [{ Keys: ['A'], Metrics: { UnblendedCost: { Amount: '2', Unit: 'USD' } } }] }] };
    assert.deepEqual(costs.parseCostResponse([page1, page2]), [{ month: '2026-11-01', service: 'A', amount: 3.5, currency: 'USD', isEstimated: false }]);
  });

  test('the daily job is registered at 06:00 UTC', async () => {
    await loadJobs();
    const job = listJobs().find((j) => j.name === 'costs.fetch');
    assert.deepEqual(job?.schedule, { every: 'day', at: '06:00', tz: 'UTC' });
  });

  test('at start-up the job runs only when nothing was tried in 20 hours', async () => {
    seam(() => sixMonths());
    assert.equal(await costs.costsCheckDueAtStart(), true);
    await costs.refreshAwsCosts();
    assert.equal(await costs.costsCheckDueAtStart(), false);
    costs.setCostExplorerForTests({ enabled: false });
    assert.equal(await costs.costsCheckDueAtStart(), false);
  });
});
