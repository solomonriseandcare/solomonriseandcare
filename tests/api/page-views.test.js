// Website page views counted by the site itself (brief 2.10, brief §5.3 "page-view
// counting with no personal data"): only public pages that were shown, by a browser,
// to someone not signed in; stored as (path, day, views) and nothing else; no cookie.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). Before each test the in-memory buffer is reset and page_view_counts is
// emptied, so each test counts from zero. Pages are requested with an ordinary desktop
// browser User-Agent (UA), since bots and headless browsers are not counted. Views are
// buffered in memory and saved in batches, so stored() flushes the buffer before reading
// the table.
// Why it matters: SRCA wanted visitor numbers without tracking anyone (no cookie, no IP,
// no third-party analytics). The table holds only an address, a day and a count.

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const pv = await import('../../src/services/pageViews.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
// A GET as an ordinary browser would send it.
const get = (url) => request.get(url).set('User-Agent', UA);

// Flush the buffered views, then read page_view_counts as { path: views }.
async function stored() {
  await pv.flushPageViews();
  const rows = await db('page_view_counts').select('path', db.raw('day::text as day'), 'views').orderBy(['path', 'day']);
  return Object.fromEntries(rows.map((r) => [r.path, r.views]));
}

// A published project, for the record-page counts.
async function makeProject(slug) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').orderBy('id').first('id');
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({ slug, name: `Project ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Auki', status: 'active', start_date: '2026-01-05', is_published: true })
    .returning('id');
  return p.id;
}

beforeEach(async () => {
  pv.pageViewsForTests({ reset: true });
  await db('page_view_counts').del();
});

// What a view stores: path, day and count only, with no cookie or session created.
describe('what is stored', () => {
  test('page_view_counts holds the address, the day and the count, nothing about visitors', async () => {
    const cols = await db('information_schema.columns').where({ table_schema: 'public', table_name: 'page_view_counts' }).pluck('column_name');
    assert.deepEqual(cols.sort(), ['created_at', 'day', 'path', 'views']);
  });

  test('a public page is counted once it is shown, with no cookie and no session', async () => {
    const before = await db('sessions').count({ n: '*' }).first().catch(() => ({ n: 0 }));
    const res = await get('/').expect(200);
    assert.equal(res.headers['set-cookie'], undefined, 'no cookie');
    const after = await db('sessions').count({ n: '*' }).first().catch(() => ({ n: 0 }));
    assert.equal(Number(after.n), Number(before.n), 'no session row');
    const day = pv.pageViewDay();
    await pv.flushPageViews();
    const rows = await db('page_view_counts').select('path', db.raw('day::text as day'), 'views');
    assert.deepEqual(rows, [{ path: '/', day, views: 1 }]);
  });

  test('the query string, letter case and a trailing slash are not part of the address', async () => {
    await get('/about?utm_source=x').expect(200);
    await get('/About/').expect((r) => assert.ok([200, 301, 308].includes(r.status)));
    await get('/about').expect(200);
    const counts = await stored();
    assert.ok(counts['/about'] >= 2, JSON.stringify(counts));
    assert.deepEqual(Object.keys(counts), ['/about']);
  });

  test('record pages: a project and an area of work', async () => {
    await makeProject('clean-water');
    await get('/projects/clean-water').expect(200);
    await get('/our-work/education').expect(200);
    const counts = await stored();
    assert.equal(counts['/projects/clean-water'], 1);
    assert.equal(counts['/our-work/education'], 1);
  });
});

// What is never counted: anything not a public page a person saw (HEAD, POST, staff
// pages, the API, files), missing pages, bots and prefetches, and signed-in staff.
describe('what is not counted', () => {
  test('HEAD, POST, staff pages, the API, files, media and the field app', async () => {
    await request.head('/').set('User-Agent', UA);
    await request.post('/inquiries').set('User-Agent', UA).type('form').send({});
    for (const url of ['/admin', '/admin/data', '/api/public/results', '/css/site.css', '/media/1', '/field/', '/login', '/get-involved/universities/my/abc123']) {
      await get(url);
    }
    assert.deepEqual(await stored(), {});
  });

  test('pages that do not exist (404)', async () => {
    await get('/no-such-page').expect(404);
    await get('/projects/not-a-project').expect(404);
    assert.deepEqual(await stored(), {});
  });

  test('robots, an empty user agent and headless browsers', async () => {
    await request.get('/').set('User-Agent', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').expect(200);
    await request.get('/').set('User-Agent', '').expect(200);
    await request.get('/').set('User-Agent', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36').expect(200);
    await request.get('/').set('User-Agent', 'curl/8.4.0').expect(200);
    assert.deepEqual(await stored(), {});
  });

  test('prefetches, the website editor and signed-in staff', async () => {
    await get('/').set('Sec-Purpose', 'prefetch').expect(200);
    await get('/?edit=1');
    const { cookie } = await signedInCookie(['admin']);
    await get('/').set('Cookie', cookie).expect(200);
    assert.deepEqual(await stored(), {});
  });
});

// Views are buffered in memory and written in batches, so a busy page costs one write
// per batch. A failed write keeps the counts, and the buffer has a size cap.
describe('batching', () => {
  test('views wait in memory and one save adds them; later saves add to the same row', async () => {
    await get('/contact').expect(200);
    await get('/contact').expect(200);
    await get('/contact').expect(200);
    assert.equal(pv.pageViewsForTests().size, 1);
    assert.deepEqual(await pv.flushPageViews(), { rows: 1, views: 3 });
    assert.deepEqual(await pv.flushPageViews(), { rows: 0, views: 0 }, 'nothing left to save');
    await get('/contact').expect(200);
    const counts = await stored();
    assert.equal(counts['/contact'], 4);
  });

  test('a failed save keeps the counts for the next one', async () => {
    pv.recordPageView('/privacy');
    pv.recordPageView('/privacy');
    // The database is briefly out of reach (a lost connection).
    const { default: appDb } = await import('../../src/db.js');
    appDb.client.raw = () => {
      throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });
    };
    try {
      assert.deepEqual(await pv.flushPageViews(), { rows: 0, views: 0 });
    } finally {
      delete appDb.client.raw; // back to the client's own method
    }
    assert.equal(pv.pageViewsForTests().size, 1, 'kept in memory');
    pv.recordPageView('/privacy');
    assert.equal((await stored())['/privacy'], 3, 'the next save adds them all');
  });

  test('an address the table would refuse is never buffered, so it cannot block later saves', async () => {
    for (const bad of ['/Not Allowed', '/About', '/a_b', '/x?y=1', '', null, `/${'a'.repeat(250)}`]) pv.recordPageView(bad);
    assert.equal(pv.pageViewsForTests().size, 0);
    pv.recordPageView('/privacy');
    assert.equal((await stored())['/privacy'], 1);
  });

  test('the buffer holds at most MAX_BUFFERED_KEYS different addresses', () => {
    pv.pageViewsForTests({ reset: true });
    for (let i = 0; i < pv.MAX_BUFFERED_KEYS; i += 1) pv.recordPageView(`/projects/p${i}`);
    pv.recordPageView('/projects/one-too-many');
    pv.recordPageView('/projects/p0');
    const snap = pv.pageViewsForTests({ reset: true });
    assert.equal(snap.size, pv.MAX_BUFFERED_KEYS);
    assert.equal(snap.dropped, 1);
    assert.equal(snap.entries[`${pv.pageViewDay()} /projects/p0`], 2, 'existing addresses keep counting');
  });
});

// The pure rules: the SRCA day (Solomon Islands time), which paths count, bot detection
// and how an inquiry's source page is named.
describe('the rules', () => {
  test('the SRCA day is Solomon Islands time (UTC+11)', () => {
    assert.equal(pv.pageViewDay(new Date('2026-11-30T14:00:00Z')), '2026-12-01');
    assert.equal(pv.pageViewDay(new Date('2026-11-30T12:59:00Z')), '2026-11-30');
  });

  test('countablePath', () => {
    assert.equal(pv.countablePath('/'), '/');
    assert.equal(pv.countablePath('/Get-Involved/Donate/'), '/get-involved/donate');
    assert.equal(pv.countablePath('/projects/a-b-c'), '/projects/a-b-c');
    assert.equal(pv.countablePath('/get-involved/universities/apply/water-filter'), '/get-involved/universities/apply/water-filter');
    assert.equal(pv.countablePath('//about'), null);
    assert.equal(pv.countablePath('/admin'), null);
    assert.equal(pv.countablePath('/projects/x/edit'), null);
    assert.equal(pv.countablePath('/get-involved/universities/my/token'), null);
    assert.equal(pv.countablePath(`/projects/${'a'.repeat(200)}`), null);
  });

  test('isLikelyBot', () => {
    assert.equal(pv.isLikelyBot(UA), false);
    assert.equal(pv.isLikelyBot('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), false);
    for (const ua of [undefined, '', 'Googlebot/2.1', 'bingbot/2.0', 'facebookexternalhit/1.1', 'python-requests/2.31', 'Wget/1.21', 'GPTBot/1.0', 'ELB-HealthChecker/2.0', 'x'.repeat(600)]) {
      assert.equal(pv.isLikelyBot(ua), true, String(ua).slice(0, 40));
    }
  });

  test('where an inquiry came from', () => {
    assert.equal(pv.pageGroupOf('/get-involved/donate'), 'Donate');
    assert.equal(pv.pageGroupOf('/get-involved'), 'Get involved');
    assert.equal(pv.pageGroupOf('/contact?x=1'), 'Contact');
    assert.equal(pv.pageGroupOf('/projects/x'), "A project's page");
    assert.equal(pv.pageGroupOf('/get-involved/universities/apply/x'), 'University board');
    assert.equal(pv.pageGroupOf('/'), 'Home');
    assert.equal(pv.pageGroupOf('/somewhere'), 'Other');
  });
});

// Reading the counts for the Data and Dashboard screens.
describe('reading the counts', () => {
  test('daily views fill missing days with zero; top pages and projects have names', async () => {
    await makeProject('reef-school');
    await db('page_view_counts').insert([
      { path: '/', day: '2026-11-01', views: 5 },
      { path: '/', day: '2026-11-03', views: 2 },
      { path: '/projects/reef-school', day: '2026-11-03', views: 9 },
      { path: '/our-work/basic-needs', day: '2026-11-02', views: 1 },
    ]);
    assert.deepEqual(await pv.dailyViews({ from: '2026-11-01', to: '2026-11-04' }), [
      { day: '2026-11-01', views: 5 },
      { day: '2026-11-02', views: 1 },
      { day: '2026-11-03', views: 11 },
      { day: '2026-11-04', views: 0 },
    ]);
    const top = await pv.topPages({ from: '2026-11-01', to: '2026-11-30' });
    assert.deepEqual(top.map((t) => [t.label, t.views]), [['Project reef-school', 9], ['Home', 7], ['Our work: Basic human needs', 1]]);
    const projects = await pv.topProjects({ from: '2026-11-01', to: '2026-11-30' });
    assert.deepEqual(projects.map((p) => [p.slug, p.views]), [['reef-school', 9]]);
    const months = await pv.viewsByBucket({ from: '2026-10-15', to: '2026-11-30', bucket: 'month' });
    assert.deepEqual(months, [{ bucket: '2026-10-01', views: 0 }, { bucket: '2026-11-01', views: 17 }]);
    assert.equal(await pv.viewsTotal({ from: '2026-11-02', to: '2026-11-03' }), 12);
  });

  test("the Dashboard's last 7 days, in the admin shell's card shape", async () => {
    // 2026-11-04 10:00 in Honiara (UTC+11).
    const now = new Date('2026-11-03T23:00:00Z');
    await db('page_view_counts').insert([
      { path: '/', day: '2026-11-04', views: 4 },
      { path: '/', day: '2026-10-29', views: 3 },
      { path: '/', day: '2026-10-28', views: 10 },
    ]);
    const d = await pv.dashboardViews({ now });
    assert.deepEqual(Object.keys(d).sort(), ['available', 'days', 'previous', 'total']);
    assert.equal(d.available, true);
    assert.equal(d.days.length, 7);
    assert.deepEqual(d.days.at(-1), { day: '2026-11-04', label: 'Wed', views: 4 });
    assert.deepEqual(d.days[0], { day: '2026-10-29', label: 'Thu', views: 3 });
    assert.equal(d.total, 7);
    assert.equal(d.previous, 10);
  });
});
