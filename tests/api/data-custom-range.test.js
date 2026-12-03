// Final polish R30 (Clint and Jaemin: "You should be able to set custom ranges of when
// you want your data"): ?range=custom&from=&to= on the Data page. Valid, reversed,
// future, too early and garbage dates; the window's buckets and previous period; the
// change lines; the form and its error; and the downloads carrying the dates (links,
// confirmation page, file name, audit, rows). Also R33's Hosting costs CSV and D2/D8's
// marks in the files (archived marked; drafts and deleted projects left out).

// Set-up: one database (plain seed). Inquiries are made through crm.receiveInquiry()
// and then moved to fixed days relative to the staff "today" (noon in the staff time
// zone, so no test sits on a midnight edge). Downloads are POSTs with the CSRF token,
// read back as bytes and parsed by rowsOf(). The date rules are tested at three
// levels: the parser in services/insights.js, the rendered Data page, and the files.
//
// Why the strictness: the dates come from the address bar, so anything can arrive.
// A bad range must fall back to the default period with a plain message, never an
// error page, and must never reach SQL as text.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const insights = await import('../../src/services/insights.js');
const crm = await import('../../src/services/crm.js');
const exportsSvc = await import('../../src/services/exports.js');
const { startOfDayIn } = await import('../../src/services/holidays.js');

const clock = await crm.crmClock();
const today = clock.today;
const tz = clock.calendar.tz;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// Noon on a staff-time day, as an instant.
const noon = (iso) => new Date(startOfDayIn(tz, iso).getTime() + 12 * 3600_000);

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const bytes = (res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const download = (who, path) => request.post(path).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).buffer(true).parse(bytes);
/** RFC 4180 rows (the files' own quoting), header first. */
// A small RFC 4180 reader for the downloads (BOM stripped), giving one object per row.
function rowsOf(buf) {
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), (i += 1);
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\r' && text[i + 1] === '\n') row.push(cell), rows.push(row), (row = []), (cell = ''), (i += 1);
    else cell += ch;
  }
  const [header, ...rest] = rows;
  return rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

let admin;
let viewer;
const ids = {};
let seq = 0;
async function inquiry(daysAgo, extra = {}) {
  seq += 1;
  const out = await crm.receiveInquiry({
    type: 'donor',
    name: `Range Person ${seq}`,
    email: `range-${process.pid}-${seq}@example.org`,
    countryCode: 'US',
    pillarKeys: ['education'],
    supportKeys: ['funding'],
    message: `Range message ${seq}`,
    consent: true,
    sourcePage: '/contact',
  });
  await db('inquiries').where({ id: out.inquiryId }).update({ submitted_at: noon(addDays(today, -daysAgo)), ...extra });
  return out.inquiryId;
}

before(async () => {
  admin = await session(['admin']);
  viewer = await session(['viewer']);
  ids.inside = await inquiry(10);
  ids.archived = await inquiry(12, { archived_at: new Date() });
  ids.before = await inquiry(40);
});

// parseCustomRange: a valid range, and each kind of bad input refused with one message.
// The earliest allowed day is Jan 1, 2025, before which the site held no data.
describe('parsing (R30)', () => {
  const q = (from, to) => ({ range: 'custom', from, to });
  test('a valid range', () => {
    assert.deepEqual(insights.parseCustomRange(q('2026-01-05', today), today), { ok: true, from: '2026-01-05', to: today });
    assert.deepEqual(insights.parseCustomRange(q(today, today), today), { ok: true, from: today, to: today }, 'one day');
    assert.equal(insights.parseCustomRange({ range: '3m' }, today), null, 'not a custom address');
  });
  test('reversed, future, too early, missing and garbage are refused with one plain error', () => {
    const err = (from, to) => insights.parseCustomRange(q(from, to), today);
    assert.match(err(today, addDays(today, -1)).error, /From date must be on or before the To date/);
    assert.match(err(addDays(today, -3), addDays(today, 1)).error, /can’t be after today/);
    assert.match(err('2024-12-31', '2025-02-01').error, /can’t be before Jan 1, 2025/);
    assert.match(err('', today).error, /Choose both/);
    assert.match(err(undefined, today).error, /Choose both/);
    for (const bad of ['2026-02-30', '0201-01-01x', "2026-01-01' or 1=1 --", '26-1-1', ['2026-01-01'], { a: 1 }]) {
      const out = err(bad, today);
      assert.equal(out.ok, false, JSON.stringify(bad));
    }
    assert.match(err('2026-02-30', today).error, /real days/);
  });
  test('resolvePeriod falls back to the default period with the error', () => {
    const p = insights.resolvePeriod(q(today, addDays(today, -5)), today);
    assert.equal(p.key, insights.DEFAULT_RANGE);
    assert.ok(p.error);
    assert.deepEqual(insights.resolvePeriod({ range: 'year' }, today), { key: 'year', error: null, typed: { from: null, to: null } });
  });
});

// rangeWindow turns two days into the instants the queries use (the To day included),
// the previous period of the same length for the change lines, and the chart buckets:
// weekly up to 92 days, monthly beyond.
describe('the window (R30)', () => {
  const win = (from, to) => insights.rangeWindow({ key: 'custom', from, to }, { clock });
  test('days, instants and the previous period of the same length just before', async () => {
    const w = await win('2026-09-01', '2026-11-30');
    assert.equal(w.key, 'custom');
    assert.equal(w.label, 'Custom');
    assert.equal(w.days, 91);
    assert.deepEqual([w.from, w.to], ['2026-09-01', '2026-11-30']);
    assert.deepEqual([w.previous.from, w.previous.to], ['2026-06-02', '2026-08-31'], '91 days before');
    assert.equal(w.since.getTime(), startOfDayIn(tz, '2026-09-01').getTime());
    assert.equal(w.until.getTime(), startOfDayIn(tz, '2026-12-01').getTime(), 'the To day is included');
    assert.equal(w.short, insights.periodText('2026-09-01', '2026-11-30'));
    assert.equal(insights.periodWordOf(w), '91 days');
  });
  test('buckets: every chart by week up to about three months (92 days, R30), then month; the 60-bucket guard stays', async () => {
    const pair = async (from, to) => {
      const w = await win(from, to);
      return [w.inquiryBucket, w.monthlyBucket];
    };
    assert.deepEqual(await pair('2026-11-01', '2026-11-14'), ['week', 'week']);
    assert.deepEqual(await pair('2026-10-01', '2026-10-31'), ['week', 'week'], '31 days, as Last 30 days');
    assert.deepEqual(await pair('2026-10-20', '2026-12-02'), ['week', 'week'], '44 days: no partial-month stubs for entries and page views');
    assert.deepEqual(await pair('2026-09-01', '2026-11-30'), ['week', 'week'], '91 days');
    assert.deepEqual(await pair('2026-09-01', '2026-12-01'), ['week', 'week'], '92 days');
    assert.deepEqual(await pair('2026-09-01', '2026-12-02'), ['month', 'month'], '93 days');
    assert.deepEqual(await pair('2026-08-01', '2026-11-30'), ['month', 'month'], '122 days');
    assert.deepEqual(await pair('2025-01-01', '2026-11-30'), ['month', 'month']);
    const one = await win('2026-11-03', '2026-11-03');
    assert.equal(insights.periodWordOf(one), 'day');
  });
  test('the figures and change lines follow the range', async () => {
    const data = await insights.insightsData({ key: 'custom', from: addDays(today, -14), to: today });
    assert.equal(data.win.key, 'custom');
    assert.equal(data.inquiries.total, 2, 'the two inside the range, the archived one counted (D2)');
    assert.match(data.headline.inquiries.change ?? '', /the 15 days before$/);
  });
});

describe('the page (R30)', () => {
  const page = (who, url) => request.get(url).set('Cookie', who.cookie);
  test('a custom range: the chip is current, the form shows its dates, links keep it', async () => {
    const from = addDays(today, -14);
    const res = await page(viewer, `/admin/data?range=custom&from=${from}&to=${today}`).expect(200);
    assert.match(res.text, new RegExp(`<a class="range-chip" href="/admin/data\\?range=custom&amp;from=${from}&amp;to=${today}#range-custom" aria-current="true">Custom range</a>`));
    assert.doesNotMatch(res.text, /href="\/admin\/data\?range=3m" aria-current/);
    assert.match(res.text, new RegExp(`<input class="control" type="date" id="range-from" name="from" value="${from}" min="2025-01-01" max="${today}" required`));
    assert.match(res.text, /<label class="field__label" for="range-to">To<\/label>/);
    assert.match(res.text, /<button type="submit" class="button button--secondary">Show<\/button>/);
    assert.match(res.text, /Custom: .* \(15 days\)/);
    assert.doesNotMatch(res.text, /id="range-error"/);
    // The Indicators filter keeps the range.
    assert.match(res.text, new RegExp(`<input type="hidden" name="from" value="${from}"><input type="hidden" name="to" value="${today}">`));
  });
  test('bad dates: the default period, one error under the form, the boxes marked', async () => {
    const res = await page(viewer, `/admin/data?range=custom&from=${today}&to=${addDays(today, -3)}`).expect(200);
    assert.match(res.text, /href="\/admin\/data\?range=3m" aria-current="true"/);
    assert.match(res.text, /<p class="field__error range-custom__error" id="range-error">The From date must be on or before the To date\. Showing the last 3 months instead\.<\/p>/);
    assert.match(res.text, /id="range-from" [^>]*aria-describedby="range-error range-help" aria-invalid="true"/);
    const junk = await page(viewer, '/admin/data?range=custom&from=%3Cscript%3E&to=1').expect(200);
    assert.doesNotMatch(junk.text, /<script>/);
    assert.match(junk.text, /id="range-error">Enter the dates as real days/);
  });
  test('All time reaching before 2025: the Custom range chip and the form start on Jan 1, 2025, a valid page', async () => {
    await db('page_view_counts').insert({ path: '/', day: '2024-11-15', views: 3 });
    try {
      const res = await page(admin, '/admin/data?range=all').expect(200);
      const chip = new RegExp(`<a class="range-chip" href="/admin/data\\?range=custom&amp;from=2025-01-01&amp;to=${today}#range-custom"`);
      assert.match(res.text, chip);
      assert.doesNotMatch(res.text, /from=2024-11-15/);
      assert.match(res.text, /id="range-from" name="from" value="2025-01-01" min="2025-01-01"/);
      const followed = await page(admin, `/admin/data?range=custom&from=2025-01-01&to=${today}`).expect(200);
      assert.doesNotMatch(followed.text, /id="range-error"/);
      assert.doesNotMatch(followed.text, /aria-invalid="true"/);
    } finally {
      await db('page_view_counts').where({ day: '2024-11-15' }).del();
    }
  });
  test('download links carry the dates', async () => {
    const from = addDays(today, -14);
    const res = await page(admin, `/admin/data?range=custom&from=${from}&to=${today}`).expect(200);
    assert.match(res.text, new RegExp(`href="/admin/data/download/inquiries\\?range=custom&amp;from=${from}&amp;to=${today}"`));
    assert.match(res.text, /href="\/admin\/data\/download\/hosting-costs\?range=custom/);
  });
});

// The custom dates travel through the confirmation page, the file name and the audit
// row; archived inquiries are included but marked, and never counted as Late.
describe('downloads for a custom range (R30)', () => {
  test('the confirmation page names the dates and posts them back', async () => {
    const from = addDays(today, -14);
    const res = await request.get(`/admin/data/download/inquiries?range=custom&from=${from}&to=${today}`).set('Cookie', admin.cookie).expect(200);
    assert.match(res.text, /Inquiries received from \w{3} \d+, \d{4} to \w{3} \d+, \d{4}\./);
    assert.match(res.text, new RegExp(`action="/admin/data/download/inquiries\\?range=custom&amp;from=${from}&amp;to=${today}"`));
    assert.match(res.text, new RegExp(`href="/admin/data\\?range=custom&amp;from=${from}&amp;to=${today}#downloads"`));
    assert.match(res.text, /The file will have 2 inquiries\./);
  });

  test('the file: its name carries the dates; only the range’s rows; archived marked; audited with the dates', async () => {
    const from = addDays(today, -14);
    const res = await download(admin, `/admin/data/download/inquiries?range=custom&from=${from}&to=${today}`).expect(200);
    assert.equal(res.headers['content-disposition'], `attachment; filename="srca-inquiries-${from}-to-${today}-${today}.csv"`);
    const rows = rowsOf(res.body);
    assert.deepEqual(rows.map((r) => Number(r['Inquiry number'])).sort((a, b) => a - b), [ids.inside, ids.archived].sort((a, b) => a - b));
    assert.equal(rows.find((r) => Number(r['Inquiry number']) === ids.archived).Archived, 'Yes');
    assert.equal(rows.find((r) => Number(r['Inquiry number']) === ids.inside).Archived, 'No');
    // D2: an archived message is never "Late", even unanswered past the reply limit.
    assert.equal(rows.find((r) => Number(r['Inquiry number']) === ids.archived)['Waiting too long for a reply'], 'No');
    assert.equal(rows.find((r) => Number(r['Inquiry number']) === ids.inside)['Waiting too long for a reply'], 'Yes');
    const audit = await db('audit_log').where({ action: 'crm.export_csv' }).orderBy('id', 'desc').first();
    assert.deepEqual(audit.after.range, { from, to: today });
    assert.equal(audit.after.rowCount, 2);
  });

  test('a crafted range falls back to the default period (never an error, never other SQL)', async () => {
    const res = await download(admin, `/admin/data/download/inquiries?range=custom&from=${encodeURIComponent("2026-01-01' or 1=1 --")}&to=${today}`).expect(200);
    assert.match(res.headers['content-disposition'], /srca-inquiries-last-3-months-/);
    const ok = rowsOf(res.body).map((r) => Number(r['Inquiry number']));
    assert.ok(ok.includes(ids.inside) && ok.includes(ids.before), 'the last 3 months');
  });

  test('a viewer cannot download, custom range or not', async () => {
    const res = await download(viewer, `/admin/data/download/inquiries?range=custom&from=${addDays(today, -5)}&to=${today}`);
    assert.equal(res.status, 403);
  });
});

// The AWS cost lines copied by the Cost Explorer job (aws_cost_cache). Amounts are real
// numbers, so a negative credit stays -12.34 (the formula guard applies to text cells
// only), while a service name shaped like a formula is still neutralised.
describe('Hosting costs CSV (R33)', () => {
  before(async () => {
    await db('aws_cost_cache').del();
    const fetched = new Date('2026-11-02T06:00:00Z');
    await db('aws_cost_cache').insert([
      { month: '2026-11-01', service: 'Amazon Relational Database Service', amount: '14.5000', fetched_at: fetched },
      { month: '2026-11-01', service: 'Tax', amount: '-12.3400', fetched_at: fetched },
      { month: '2026-11-01', service: '=HYPERLINK("https://evil.example","x")', amount: '0.0100', fetched_at: fetched },
      { month: '2026-10-01', service: 'Amazon Simple Email Service', amount: '0.1000', fetched_at: fetched, is_estimated: true },
    ]);
  });

  test('content: month, category, service, amount as a number (a credit stays -12.34), fetched at', async () => {
    const res = await download(admin, '/admin/data/download/hosting-costs').expect(200);
    assert.match(res.headers['content-disposition'], /^attachment; filename="srca-hosting-costs-\d{4}-\d{2}-\d{2}\.csv"$/);
    const text = res.body.toString('utf8');
    const rows = rowsOf(res.body);
    assert.deepEqual(Object.keys(rows[0]), ['Month', 'Category', 'AWS service', 'Amount (USD)', 'Currency', 'Month still running (estimate)', 'Copied from AWS']);
    const rds = rows.find((r) => r['AWS service'] === 'Amazon Relational Database Service');
    assert.deepEqual([rds.Month, rds.Category, rds['Amount (USD)'], rds.Currency], ['2026-11', 'Database', '14.5', 'USD']);
    const credit = rows.find((r) => r['AWS service'] === 'Tax');
    assert.equal(credit['Amount (USD)'], '-12.34', 'a negative credit is a number, not neutralised text');
    assert.ok(text.includes(',-12.34,'), 'no apostrophe in front of the negative amount');
    assert.ok(!text.includes("'-12.34"));
    const evil = rows.find((r) => r['AWS service'].includes('HYPERLINK'));
    assert.ok(evil['AWS service'].startsWith("'="), 'a text cell that looks like a formula is neutralised');
    assert.equal(rows.find((r) => r['AWS service'] === 'Amazon Simple Email Service')['Month still running (estimate)'], 'Yes');
    assert.match(rds['Copied from AWS'], /^2026-11-02 \d{2}:\d{2}$/);
    const audit = await db('audit_log').where({ action: 'data.export_csv' }).orderBy('id', 'desc').first();
    assert.equal(audit.entity_id, 'hosting-costs');
    assert.equal(audit.after.rowCount, 4);
  });

  test('the guard: admins only, a recent sign-in code, the CSRF token', async () => {
    assert.equal((await download(viewer, '/admin/data/download/hosting-costs')).status, 403);
    await request.get('/admin/data/download/hosting-costs').set('Cookie', viewer.cookie).expect(403);
    await request.post('/admin/data/download/hosting-costs').set('Cookie', admin.cookie).expect(403);
    const stale = await session(['admin']);
    await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', '0')::json where sess ->> 'userId' = ?`, [String(stale.id)]);
    const res = await download(stale, '/admin/data/download/hosting-costs');
    assert.equal(res.status, 303);
    assert.match(res.headers.location, /^\/mfa\?next=/);
  });

  test('the confirmation page from Spending goes back there; it holds no names', async () => {
    const res = await request.get('/admin/data/download/hosting-costs?back=spending').set('Cookie', admin.cookie).expect(200);
    assert.match(res.text, /href="\/admin\/spending">Back to Spending &amp; traffic</);
    assert.match(res.text, /action="\/admin\/data\/download\/hosting-costs\?range=3m&amp;back=spending"/);
    assert.match(res.text, /The file will have 4 cost lines\./);
    assert.match(res.text, /It holds no names or messages\./);
  });

  test('nothing copied: the file has only its headings', async () => {
    const saved = await db('aws_cost_cache').select('*');
    await db('aws_cost_cache').del();
    try {
      const res = await download(admin, '/admin/data/download/hosting-costs').expect(200);
      assert.equal(rowsOf(res.body).length, 0);
    } finally {
      await db('aws_cost_cache').insert(saved);
    }
  });
});

// Drafts and Recently deleted projects must never appear in the projects or entries
// files, even when they have approved entries in the period.
describe('drafts and deleted projects leave the files (D8)', () => {
  test('the projects and entries files list live projects only', async () => {
    const base = await db('project_types').first('id', 'default_focus_area_id');
    const province = await db('provinces').first('id');
    const make = async (name, extra) =>
      (
        await db('projects')
          .insert({ slug: `csv-${randomUUID().slice(0, 8)}`, name, project_type_id: base.id, focus_area_id: base.default_focus_area_id, province_id: province.id, area_label: 'Auki', status: 'active', start_date: '2026-01-01', ...extra })
          .returning('id')
      )[0].id;
    const live = await make('CSV live project', {});
    const gone = await make('CSV deleted project', { deleted_at: new Date() });
    const draft = await make('CSV draft project', { is_draft: true });
    const field = await signedInCookie(['field']);
    for (const pid of [live, gone]) {
      await db('field_reports').insert({ id: randomUUID(), project_id: pid, entry_type: 'visit', submitted_by: field.id, device_created_at: new Date(), visit_date: addDays(today, -2), gps_status: 'skipped', client_app_version: 'test', status: 'approved', reviewed_by: admin.id, reviewed_at: new Date() });
    }
    const projects = rowsOf((await download(admin, '/admin/data/download/projects').expect(200)).body).map((r) => Number(r['Project number']));
    assert.ok(projects.includes(live));
    assert.ok(!projects.includes(gone) && !projects.includes(draft));
    const entries = rowsOf((await download(admin, '/admin/data/download/entries?range=30d').expect(200)).body).map((r) => r.Project);
    assert.ok(entries.includes('CSV live project'));
    assert.ok(!entries.includes('CSV deleted project'));
    assert.equal(exportsSvc.EXPORT_KINDS.includes('hosting-costs'), true);
  });
});
