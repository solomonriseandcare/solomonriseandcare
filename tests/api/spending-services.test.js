// Final polish R33 (Round 1: "by service"; call 18): under the cost by category,
// Spending & traffic lists each category's AWS services and amounts (from the daily
// copy; no AWS call), and admins get the Hosting costs CSV link. Nothing cached: the
// page still says "Not connected yet" and offers no file.
//
// Set-up: one app and database, an admin and a viewer. Each test empties the cost
// tables, and the Cost Explorer stand-in throws if called, so these tests prove the
// page reads only the stored copy. cached() writes one month of rows as the daily job
// would, an hour old.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const costs = await import('../../src/services/costs.js');

const admin = await signedInCookie(['admin']);
const viewer = await signedInCookie(['viewer']);
const page = (who) => request.get('/admin/spending').set('Cookie', who.cookie);

const NOW = new Date();
const month = `${NOW.getUTCFullYear()}-${String(NOW.getUTCMonth() + 1).padStart(2, '0')}-01`;

beforeEach(async () => {
  await db('aws_cost_cache').del();
  await db('aws_cost_fetches').del();
  costs.setCostExplorerForTests({ enabled: true, getCostAndUsage: async () => { throw new Error('no AWS call in this test'); } });
});
after(() => costs.setCostExplorerForTests());

async function cached() {
  const at = new Date(NOW.getTime() - 3600_000);
  await db('aws_cost_cache').insert([
    { month, service: 'Amazon Elastic Compute Cloud - Compute', amount: '12.0000', fetched_at: at },
    { month, service: 'EC2 - Other', amount: '3.5000', fetched_at: at },
    { month, service: 'Amazon Relational Database Service', amount: '14.5000', fetched_at: at },
    { month, service: 'AWS Secrets Manager', amount: '0.8000', fetched_at: at },
  ]);
  await db('aws_cost_fetches').insert({ kind: 'scheduled', outcome: 'ok', attempted_at: at });
}

test('each category lists its AWS services and amounts, largest first', async () => {
  await cached();
  const p = await costs.costPage({ now: NOW });
  const web = p.current.categories.find((c) => c.key === 'web_servers');
  assert.deepEqual(web.services, [
    { service: 'Amazon Elastic Compute Cloud - Compute', amount: 12, currency: 'USD' },
    { service: 'EC2 - Other', amount: 3.5, currency: 'USD' },
  ]);
  assert.equal(web.amount, 15.5);

  const res = await page(admin).expect(200);
  assert.match(res.text, /<h3>By AWS service<\/h3>/);
  assert.match(res.text, /<summary>Web servers: \$15\.50, 2 AWS services<\/summary>/);
  assert.match(res.text, /<summary>Database: \$14\.50, 1 AWS service<\/summary>/);
  assert.match(res.text, /<th scope="row">EC2 - Other<\/th><td class="num">\$3\.50<\/td>/);
  assert.match(res.text, /<summary>Other: \$0\.80, 1 AWS service<\/summary>/);
  assert.doesNotMatch(res.text, /<summary>Email:/, 'a category with nothing this month has no list');
  assert.doesNotMatch(res.text, /\sstyle="/);
});

test('admins get the Hosting costs CSV link; View only does not', async () => {
  await cached();
  const res = await page(admin).expect(200);
  assert.match(res.text, /<a href="\/admin\/data\/download\/hosting-costs\?back=spending">Download the monthly costs as a spreadsheet \(CSV\)<\/a>/);
  const v = await page(viewer).expect(200);
  assert.match(v.text, /By AWS service/, 'View only still sees the services');
  assert.doesNotMatch(v.text, /hosting-costs/);
});

test('nothing cached: "Not connected yet" as before, no services and no file', async () => {
  const res = await page(admin).expect(200);
  assert.match(res.text, /Not connected yet/);
  assert.doesNotMatch(res.text, /By AWS service/);
  assert.doesNotMatch(res.text, /hosting-costs/);
});

test('share buttons: a table only when the footer counter has counted something (R33, optional)', async () => {
  await db('share_click_counts').del();
  assert.doesNotMatch((await page(admin).expect(200)).text, /Share buttons, last 30 days/);
  const day = new Date().toISOString().slice(0, 10);
  await db('share_click_counts').insert([
    { day, platform: 'whatsapp', clicks: 7 },
    { day, platform: 'facebook', clicks: 3 },
    { day: '2020-01-01', platform: 'x', clicks: 50 },
  ]);
  const res = await page(viewer).expect(200);
  assert.match(res.text, /<h2 id="spend-shares-title" class="card__title data-card__title">Share buttons, last 30 days<\/h2>/);
  assert.ok(res.text.indexOf('>WhatsApp<') < res.text.indexOf('>Facebook<'), 'most pressed first');
  assert.doesNotMatch(res.text, /<th scope="row" class="bar-list__label">X</, 'older than 30 days is left out');
});
