// Old admin addresses (brief §2.13: "Redirect their old addresses to the new place
// (301) so bookmarks work"; MASTER_PLAN §3.2, admin-shell.md §15.2).
//
// Every row of src/admin/redirects.js is checked against the app as it is mounted
// today: a row whose old screen is gone answers 301 to its new place, which opens; a
// row whose old screen still answers (its area is not rebuilt yet) steps aside and the
// old screen opens. Either way, the row's target opens for an admin today, so the day
// an area removes its old screen, the redirect already leads somewhere real.

// How the redirects work: src/admin/redirects.js (with one file per area under
// src/admin/redirects/) lists old addresses, each with its new place, a reason, and
// optional rules (a `when` test, query keys to keep). The redirect router is mounted
// before the screens, and a row only redirects while no live screen answers its address
// (activeRedirects), so an area can keep an old screen until its rebuild lands.
//
// Set-up: one database with seed-demo.sql (so ids in the sample addresses exist) and an
// admin session. tests/helpers/routes.js inventory() lists what the app really mounts.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { inventory } from '../helpers/routes.js';

const { app, request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { ROOT_DIR } = await import('../../src/config.js');
const { LEGACY_REDIRECTS, activeRedirects, legacyLocation, compileLegacy, matchLegacy, liveGetRoutes, samplePath } = await import('../../src/admin/redirects.js');
const { adminLinks } = await import('../../src/admin/nav.js');

let admin;
let ids;
before(async () => {
  admin = await signedInCookie(['admin']);
  ids = {
    project: (await db('projects').first('id').orderBy('id')).id,
    consent: (await db('consent_records').first('id').orderBy('id'))?.id ?? 1,
    crm: (await db('crm_records').first('id').orderBy('id')).id,
    metric: (await db('metric_definitions').first('id').orderBy('id')).id,
  };
});
const get = (url) => request.get(url).set('Cookie', admin.cookie);

/** A real address for a row's pattern: ids of rows that exist, a real email template. */
// Pick an id that exists for the kind of address (a project, a consent record, a metric
// or a contact) so the redirect's target opens instead of answering 404.
function sampleFor(row) {
  const id = row.from.startsWith('/admin/projects/numbers')
    ? ids.metric
    : row.from.startsWith('/admin/projects/')
      ? ids.project
      : row.from.startsWith('/admin/consent')
        ? ids.consent
        : ids.crm;
  return row.from
    .replace(':template', 'inquiry_auto_reply')
    .replace(':kind', 'records')
    .replace(/:id/g, String(id))
    .replace(/\{\/\*\w+\}/g, '');
}
/** The request a row's target is worked out from (params, query). */
// The params and query a real request to this URL would carry, for working out the
// target the same way the router does.
function fakeReq(row, url) {
  const u = new URL(url, 'http://x');
  const m = compileLegacy(row.from).exec(u.pathname);
  const names = [...row.from.matchAll(/:(\w+)/g)].map((x) => x[1]);
  return { params: Object.fromEntries(names.map((n, i) => [n, m?.[i + 1]])), query: Object.fromEntries(u.searchParams) };
}

// The table on its own: well-formed rows, every address the brief removed has one, a few
// kept addresses have none, and targets are built safely (only digits are accepted as
// ids from the query string; anything else goes to the list).
describe('the table', () => {
  test('every row is a GET string pattern under /admin, with a reason, from a sidebar area’s file', () => {
    assert.ok(LEGACY_REDIRECTS.length >= 35, `${LEGACY_REDIRECTS.length} rows`);
    for (const r of LEGACY_REDIRECTS) {
      assert.ok(r.from.startsWith('/admin/'), r.from);
      assert.ok(r.why && r.why.length > 10, `${r.from}: why`);
      assert.ok(r.area, `${r.from}: area`);
    }
    const froms = LEGACY_REDIRECTS.map((r) => r.from);
    assert.equal(new Set(froms).size, froms.length, 'no address twice');
  });

  test('covers every address the brief removes (§2.13)', () => {
    for (const old of [
      '/admin/review', // Needs review
      '/admin/approvals', // the approval queue
      '/admin/administration', // Overview
      '/admin/consent', // People & consent
      '/admin/projects/plans', // Check-in plans
      '/admin/projects/checkins', // Check-ins due and overdue
      '/admin/projects/templates', // Check-in plan templates
      '/admin/projects/progress', // Progress
      '/admin/map', // Map & featured projects
      '/admin/projects/numbers', // Numbers we count
      '/admin/entries', // Field entries
      '/admin/website/shared',
      '/admin/website/data-driven',
      '/admin/website/retired',
      '/admin/website/text',
      '/admin/website/review',
      '/admin/website/navigation',
      '/admin/website/emails',
      '/admin/website/brand',
      '/admin/media', // Photos & files
    ]) {
      assert.ok(matchLegacy(old), `${old} has a row`);
    }
    // Kept on purpose (admin-shell.md §8.3): the entry page, public "where does this number
    // come from" links, the guide.
    for (const kept of ['/admin/entries/1', '/admin/projects/numbers/1/sources', '/admin/guide', '/admin/projects/tags']) {
      assert.equal(matchLegacy(kept), null, `${kept} is not redirected`);
    }
  });

  test('targets: params filled in, chosen query keys kept, the hash last', () => {
    const row = { from: '/admin/x/:id', to: '/admin/y/:id?a=1#z', keepQuery: ['page'] };
    assert.equal(legacyLocation(row, { params: { id: '7' }, query: { page: 'Home', other: '1' } }), '/admin/y/7?a=1&page=Home#z');
    const crm = LEGACY_REDIRECTS.find((r) => r.from === '/admin/crm');
    assert.equal(legacyLocation(crm, { params: {}, query: { awaiting: '1' } }), adminLinks.inquiries.newMessages(), 'the weekly email’s link');
    assert.equal(legacyLocation(crm, { params: {}, query: {} }), adminLinks.inquiries.contacts());
    const entries = LEGACY_REDIRECTS.find((r) => r.from === '/admin/entries');
    assert.equal(legacyLocation(entries, { params: {}, query: { show: 'needs_changes', project: '4' } }), adminLinks.projects.review({ project: '4', status: 'sent_back' }));
  });

  // Final polish R28: the University board's Applications list is gone.
  test('/admin/board: Open problems; ?app=ID the application’s page; ?problem=ID the problem’s list of applications', async () => {
    const board = matchLegacy('/admin/board');
    assert.equal(board?.area, 'board');
    const to = (query) => legacyLocation(board, { params: {}, query });
    assert.equal(to({}), adminLinks.board.problems());
    assert.equal(to({ stage: 'funded', waiting: '1' }), '/admin/board/problems');
    assert.equal(to({ app: '7' }), adminLinks.board.application(7));
    assert.equal(to({ problem: '3' }), adminLinks.board.problemApplications(3));
    assert.equal(to({ problem: '3', app: '7' }), '/admin/board/applications/7');
    for (const bad of [{ app: 'x' }, { app: ['1', '2'] }, { problem: '../1' }, { app: '1'.repeat(16) }]) assert.equal(to(bad), '/admin/board/problems', JSON.stringify(bad));
    assert.equal(matchLegacy('/admin/board/problems'), null, 'Open problems itself is not redirected');
    assert.equal(matchLegacy('/admin/board/applications/7'), null, 'an application’s page is kept');

    const [app] = await db('applications').orderBy('id').limit(1).select('id', 'problem_id');
    for (const [url, location] of [
      ['/admin/board', '/admin/board/problems'],
      [`/admin/board?app=${app.id}`, `/admin/board/applications/${app.id}`],
      [`/admin/board?problem=${app.problem_id}`, `/admin/board/problems/${app.problem_id}#applications`],
    ]) {
      const res = await get(url).expect(301);
      assert.equal(res.headers.location, location, url);
      await get(location.split('#')[0]).expect(200);
    }
  });
});

// Against the mounted app: each active row answers 301 to a page that opens, each row
// with a live screen steps aside, only GET is redirected (a POST to an old address is a
// plain 404, never forwarded), and no screen still links to an address that redirects.
describe('in the app', () => {
  test('a row whose old screen is gone redirects (301) to a page that opens; one still served steps aside', async () => {
    const active = activeRedirects(app);
    // Every GET screen except the redirects themselves (the inventory de-duplicates by
    // path, and the redirect router is mounted first, so it is read separately).
    const live = liveGetRoutes(app);
    assert.ok(live.length > 50 && inventory(app).length > live.length);
    let redirected = 0;
    for (const row of LEGACY_REDIRECTS) {
      const url = sampleFor(row);
      const res = await get(url);
      const servedLive = live.some((path) => compileLegacy(row.from).test(samplePath(path)));
      assert.equal(active.has(row), !servedLive, `${row.from}: active exactly when no live screen answers it`);
      if (active.has(row) && (!row.when || row.when(fakeReq(row, url)))) {
        assert.equal(res.status, 301, `${url} → ${res.status}`);
        assert.equal(res.headers.location, legacyLocation(row, fakeReq(row, url)), url);
        const target = await get(res.headers.location.split('#')[0]);
        assert.equal(target.status, 200, `${url} → ${res.headers.location} → ${target.status}`);
        redirected += 1;
      } else {
        assert.notEqual(res.status, 301, `${url} is still a live screen`);
      }
    }
    assert.ok(redirected >= 3, `${redirected} rows redirect today (at least the Dashboard's three)`);
    for (const old of ['/admin/review', '/admin/approvals?type=x', '/admin/administration']) {
      const res = await get(old).expect(301);
      assert.equal(res.headers.location, '/admin', `${old}: query dropped`);
    }
  });

  test('every target opens for an admin today (interim targets are live screens)', async () => {
    for (const row of LEGACY_REDIRECTS) {
      const url = sampleFor(row);
      const to = legacyLocation(row, fakeReq(row, url)).split('#')[0];
      const res = await get(to);
      const ok = res.status === 200 || (res.status === 301 && (await get(res.headers.location.split('#')[0])).status === 200);
      assert.ok(ok, `${row.from} → ${to} → ${res.status}`);
    }
  });

  test('only GET is redirected; a form posted to an old address is not found', async () => {
    const { body } = await request.get('/api/auth/session').set('Cookie', admin.cookie).expect(200);
    const res = await request.post('/admin/review').set('Cookie', admin.cookie).set('X-CSRF-Token', body.csrfToken).type('form').send({});
    assert.equal(res.status, 404, 'a POST is answered by the admin’s not-found page, never sent on');
  });

  test('no screen links or redirects to an address that now redirects', () => {
    // A link to a removed screen works (301) but takes staff somewhere they did not
    // choose: the board's "progress reports waiting" line and the website review's
    // back link both landed on the Dashboard this way. Only rows that redirect today
    // are checked; rows still waiting for their area's rebuild are the owner's to
    // re-point when the old screen goes (MASTER_PLAN §3.2; the full scan is 3B's).
    const active = activeRedirects(app);
    const files = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(js|ejs)$/.test(e.name)) files.push(full);
      }
    };
    walk(join(ROOT_DIR, 'src'));
    walk(join(ROOT_DIR, 'public/js/admin'));
    const skip = new Set([join(ROOT_DIR, 'src/admin/redirects.js')]);
    const found = [];
    for (const file of files) {
      if (skip.has(file) || file.startsWith(join(ROOT_DIR, 'src/admin/redirects/'))) continue;
      // A nav module's `aliases` are path prefixes the area claims (an entry's page under
      // /admin/entries/:id), not links, so they are left out.
      const text = readFileSync(file, 'utf8').replace(/aliases:\s*\[[^\]]*\]/g, '');
      // An EJS tag inside an address (/admin/entries/<%= id %>) is part of it.
      for (const m of text.matchAll(/["'`](\/admin\/(?:[^"'`\s<>]|<%[\s\S]*?%>)*)/g)) {
        // A POST form's action is a live POST route; the table only redirects GET.
        if (/method="post"[^>]*action=$/i.test(text.slice(Math.max(0, m.index - 200), m.index))) continue;
        const path = m[1].replace(/\$\{[^}]*\}/g, '1').replace(/<%[\s\S]*?%>/g, '1').split(/[?#]/)[0];
        const row = matchLegacy(path);
        if (row && active.has(row)) found.push(`${file.slice(ROOT_DIR.length + 1)}: ${m[1]} → ${row.from}`);
      }
    }
    // Final polish R-DOCS: /admin/website/documents is a screen again (its legacy row is
    // gone), so nothing is allowed here any more.
    assert.deepEqual(found, []);
  });

  test('visitors are sent to sign in and field accounts refused, as for every admin page', async () => {
    const visitor = await request.get('/admin/review');
    assert.equal(visitor.status, 303);
    assert.match(visitor.headers.location, /^\/login\?next=/);
    const field = await signedInCookie(['field']);
    await request.get('/admin/review').set('Cookie', field.cookie).expect(403);
  });
});

// The document staff use to find moved screens must list every old address.
describe('docs/ADMIN_NAVIGATION.md', () => {
  test('lists every old address', () => {
    const doc = readFileSync(`${ROOT_DIR}/docs/ADMIN_NAVIGATION.md`, 'utf8');
    for (const r of LEGACY_REDIRECTS) assert.ok(doc.includes(`\`${r.from}\``), `${r.from} is in the doc`);
  });
});
