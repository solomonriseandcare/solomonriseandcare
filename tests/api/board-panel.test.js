// University board after the final polish (FINAL_POLISH_PROMPT §7.G):
//
//   R28 (call 14, "University Board/ applications, remove this page"): the Applications
//   list, its chips, filters and side panel are gone. /admin/board answers 301 to Open
//   problems (?app=ID to that application's page, ?problem=ID to that problem's page);
//   the sidebar opens Open problems with no badge; each problem's page lists its
//   applications and the list's count links there; the money for funded teams sits at
//   the foot of Open problems; no rendered page links to /admin/board?app=.
//
//   R29 (call 15): a new problem can't be archived (Draft, Open, Closed only); the edit
//   form keeps Archived; each row has Edit; closed → Reopen or Archive, archived →
//   Unarchive (to closed); an Archived view (?show=archived) with its count, which the
//   main list leaves out; Select more: Close and Archive (Unarchive in the Archived
//   view), each item through setProblemStatus, audited board.problem_update.
//
//   Fixes after review (2026-12-02): Select more's Archive skips drafts (as the row,
//   which offers Archive only on a closed problem), and Unarchive brings a problem that
//   was not on the website when it was archived back as a draft, so Archive then
//   Unarchive never gives a draft a public page past Publish's checks. D4 (R23): the
//   board is admins' alone; a Website editor is refused every board page and post.

// Set-up: one database (plain seed). Sessions come from signedInCookie(). Problems and
// applications are inserted straight into the tables by the helpers below; scoring,
// decisions and status changes go through services/board.js or the real forms. As in
// board.test.js, `editor` is an admin since R23 and `websiteEditor` is the real editor
// role, used to prove the refusals. Board emails are only logged (EMAIL_MODE=log).
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const board = await import('../../src/services/board.js');
const { getPublicProblem } = await import('../../src/services/portal.js');
const { ADMIN_NAV, adminLinks, areaForPath } = await import('../../src/admin/nav.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}-${randomBytes(2).toString('hex')}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles, { displayName: `Panel ${roles.join(' ')} ${++seq}` });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let pillarId;
let admin;
let editor;
let websiteEditor;
let viewer;

async function problem({ status = 'open', funding = 1500, dates = true, criteria = true, title } = {}) {
  const [p] = await db('open_problems')
    .insert({
      slug: unique('problem'),
      title: title ?? unique('Panel problem'),
      summary: 'A test problem.',
      details: 'Details.',
      pillar_id: pillarId,
      funding_available_usd: funding,
      applications_open_at: dates ? db.raw("now() - interval '1 day'") : null,
      applications_close_at: dates ? db.raw("now() + interval '30 days'") : null,
      status,
    })
    .returning(['id', 'title']);
  let c1 = null;
  if (criteria) [{ id: c1 }] = await db('rubric_criteria').insert({ problem_id: p.id, name: 'Understands the problem', weight: 1, max_score: 5, sort_order: 1 }).returning('id');
  return { id: p.id, title: p.title, c1 };
}

async function application(problemId, over = {}) {
  const [record] = await db('crm_records').insert({ display_name: unique('Uni'), record_kind: 'organization', relationship_type: 'university', country_code: 'US' }).returning('id');
  const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Lina Park', email: `${unique('lina')}@example.edu`, is_primary: true }).returning('id');
  const [a] = await db('applications')
    .insert({
      problem_id: problemId,
      record_id: record.id,
      contact_id: contact.id,
      team_name: unique('Team'),
      university_name: 'BYU Marriott School',
      program: 'Information Systems',
      team_size: 4,
      proposal_summary: 'We will track clean water use.\n\nSecond paragraph.',
      requested_amount_usd: 2500,
      proposed_start: '2027-01-01',
      proposed_end: '2027-04-30',
      access_token_hash: randomBytes(32).toString('hex'),
      access_token_expires_at: new Date(Date.now() + 86_400_000),
      ...over,
    })
    .returning(['id', 'team_name']);
  return { id: a.id, team: a.team_name };
}

// Small readers of rendered HTML: the application (or problem) ids a page lists, in
// order; a problem's current status; and one problem's table row in the list.
const ids = (html, attr = 'data-application-id') => [...html.matchAll(new RegExp(`${attr}="(\\d+)"`, 'g'))].map((m) => Number(m[1]));
const statusOf = async (id) => (await db('open_problems').where({ id }).first('status')).status;
const rowOf = (html, id) => new RegExp(`<tr data-problem-id="${id}">[\\s\\S]*?</tr>`).exec(html)?.[0] ?? '';

before(async () => {
  ({ id: pillarId } = await db('pillars').orderBy('id').first('id'));
  // Final polish R23: the Website editor opens only the Website now; the board's reviewer
  // here is an admin, and websiteEditor checks the refusals.
  [admin, editor, viewer, websiteEditor] = await Promise.all([session(['admin']), session(['admin']), session(['viewer']), session(['editor'])]);
});

// ---------------------------------------------------------------------------------

// R28 removed the Applications list. Old links and bookmarks must still land somewhere
// sensible (301, and never to an address built from bad input), every application must
// still be reachable from its problem's page, and no page may link to the removed list.
describe('R28: the Applications page is gone', () => {
  test('/admin/board answers 301: to Open problems, ?app=ID to the application, ?problem=ID to the problem', async () => {
    const p = await problem();
    const app = await application(p.id);
    const to = async (url) => (await page(admin, url).expect(301)).headers.location;
    assert.equal(await to('/admin/board'), '/admin/board/problems');
    assert.equal(await to('/admin/board?stage=new&waiting=1'), '/admin/board/problems');
    assert.equal(await to(`/admin/board?app=${app.id}`), `/admin/board/applications/${app.id}`);
    assert.equal(await to(`/admin/board?problem=${p.id}`), `/admin/board/problems/${p.id}#applications`);
    assert.equal(await to(`/admin/board?problem=${p.id}&app=${app.id}`), `/admin/board/applications/${app.id}`, 'the application wins');
    // Anything that is not an id goes to the list, never somewhere made up.
    assert.equal(await to('/admin/board?app=../../x&problem=1e3'), '/admin/board/problems');
    assert.equal(await to('/admin/board?app=1&app=2'), '/admin/board/problems');
    // The targets open for the board's reviewers (admins, D4).
    await page(editor, `/admin/board/applications/${app.id}`).expect(200);
    await page(editor, `/admin/board/problems/${p.id}`).expect(200);
    // Still behind the board's own rule: a viewer and a Website editor are refused at the
    // target (the redirect itself is the staff guard's; editor-guards.test.js allows the
    // 301 on legacy rows), a visitor sent to sign in.
    for (const who of [viewer, websiteEditor]) {
      await page(who, '/admin/board/problems').expect(403);
      assert.equal((await page(who, `/admin/board?app=${app.id}`)).headers.location, `/admin/board/applications/${app.id}`);
      await page(who, `/admin/board/applications/${app.id}`).expect(403);
    }
    const visitor = await request.get('/admin/board');
    assert.equal(visitor.status, 303);
    // The panel route went with the list.
    await page(admin, `/admin/board/applications/${app.id}/panel`).expect(404);
  });

  test('the sidebar item opens Open problems, has no badge, and owns the application pages', async () => {
    const item = ADMIN_NAV.find((i) => i.key === 'board');
    assert.equal(item.href, '/admin/board/problems');
    assert.deepEqual([...item.badges], []);
    assert.deepEqual(item.tabs.map((t) => t.key), ['problems']);
    assert.equal(areaForPath('/admin/board/applications/4').key, 'board');
    assert.equal(areaForPath('/admin/board/problems/2').key, 'board');
    assert.equal(adminLinks.board.home(), '/admin/board/problems');
    // Activity history's "the application" link (services/activity.js) follows.
    assert.equal(adminLinks.board.applicationPanel(7), '/admin/board/applications/7');
    const res = await page(admin, '/admin/board/problems').expect(200);
    const side = /<a[^>]*data-admin-area="board"[^>]*>[\s\S]*?<\/a>/.exec(res.text)[0];
    assert.match(side, /href="\/admin\/board\/problems"/);
    assert.doesNotMatch(side, /side-badge/);
    assert.match(res.text, /data-admin-area="board" aria-current="page"/);
    assert.doesNotMatch(res.text, /class="tabs__tab"[^>]*>Applications/, 'no Applications tab');
  });

  test('each problem’s page lists its applications: team, kind, status with score, sent, a link', async () => {
    const p = await problem();
    const other = await problem();
    const fresh = await application(p.id);
    const declined = await application(p.id, { status: 'declined', decided_at: new Date(), decision_note: 'Not this time.' });
    const scored = await application(p.id, { status: 'under_review' });
    await board.saveReview(scored.id, { [`score_${p.c1}`]: '4', recommendation: 'fund', submit: true }, { user: editor.user });
    const elsewhere = await application(other.id);
    const free = await problem({ funding: null });
    const work = await application(free.id, { kind: 'submission', team_size: null, requested_amount_usd: null, proposed_start: null, proposed_end: null });

    const res = await page(admin, `/admin/board/problems/${p.id}`).expect(200);
    const section = /<section class="admin-section" aria-labelledby="applications-title" id="applications">[\s\S]*?<\/section>/.exec(res.text)[0];
    assert.match(section, /<h2 id="applications-title">Applications \(3\)<\/h2>/);
    // Waiting ones first, oldest first; decided ones after. Never another problem's.
    assert.deepEqual(ids(section), [fresh.id, scored.id, declined.id]);
    assert.ok(!ids(section).includes(elsewhere.id));
    for (const a of [fresh, scored, declined]) assert.match(section, new RegExp(`href="/admin/board/applications/${a.id}">${a.team}</a>`));
    assert.match(section, /Application for funding<span class="muted board-row-note">Asks \$2,500<\/span>/);
    assert.match(section, />Being reviewed<\/span>/);
    assert.match(section, /data-weighted>Score 80%/);
    assert.match(section, /data-weighted>No reviews yet/);
    assert.match(section, />Declined<\/span>/);
    assert.match(section, /data-label="Sent"/);
    // The header's count links here.
    assert.match(res.text, /href="#applications">3 applications</);
    // A submission says so.
    const w = await page(editor, `/admin/board/problems/${free.id}`).expect(200);
    assert.match(new RegExp(`data-application-id="${work.id}"[\\s\\S]*?</tr>`).exec(w.text)[0], /Finished work/);
    // None yet: a plain line.
    const none = await problem();
    assert.match((await page(admin, `/admin/board/problems/${none.id}`).expect(200)).text, /No applications yet\./);
    // A new problem has no list.
    assert.doesNotMatch((await page(admin, '/admin/board/problems/new').expect(200)).text, /id="applications"/);
  });

  test('every application is reachable from its problem: the list’s count and the application’s back link', async () => {
    const p = await problem();
    const a1 = await application(p.id);
    const a2 = await application(p.id, { status: 'approved', decided_at: new Date() });
    const list = await page(admin, '/admin/board/problems').expect(200);
    assert.match(rowOf(list.text, p.id), new RegExp(`<a href="/admin/board/problems/${p.id}#applications" data-applications-link aria-label="2 applications for [^"]+">2</a> <span class="muted">\\(1 waiting\\)</span>`));
    const listed = ids((await page(admin, `/admin/board/problems/${p.id}`).expect(200)).text);
    for (const a of [a1, a2]) {
      assert.ok(listed.includes(a.id), `application ${a.id} is on its problem's page`);
      const detail = await page(admin, `/admin/board/applications/${a.id}`).expect(200);
      assert.match(detail.text, new RegExp(`class="page-header__back" href="/admin/board/problems/${p.id}#applications">`), 'back to its problem');
    }
    // Every application in the database is on its problem's page.
    const all = await db('applications').select('id', 'problem_id');
    const byProblem = new Map();
    for (const a of all) byProblem.set(a.problem_id, [...(byProblem.get(a.problem_id) ?? []), a.id]);
    for (const [pid, appIds] of byProblem) {
      const shown = ids((await page(editor, `/admin/board/problems/${pid}`).expect(200)).text);
      for (const id of appIds) assert.ok(shown.includes(id), `application ${id} on problem ${pid}`);
    }
  });

  test('forms on the application page come back to it (the panel’s returnTo is gone)', async () => {
    const p = await problem();
    const app = await application(p.id);
    const r = await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', recommendation: 'fund', intent: 'submit', returnTo: `/admin/board?app=${app.id}` }).expect(303);
    assert.equal(r.headers.location, `/admin/board/applications/${app.id}#your-review`);
    const ok = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline', note: 'Not this round.', returnTo: '/admin/board' }).expect(303);
    assert.equal(ok.headers.location, `/admin/board/applications/${app.id}#decision`);
  });

  test('the money for funded teams is at the foot of Open problems', async () => {
    const p = await problem();
    const funded = await application(p.id);
    await board.decideApplication(funded.id, { decision: 'approve' }, { user: admin.user });
    await board.addMilestone(funded.id, { title: 'Totals', dueOn: '2030-01-01', amountUsd: '5' }, { user: admin.user });
    const totals = await board.boardTotals();
    for (const view of ['/admin/board/problems', '/admin/board/problems?show=archived']) {
      const html = (await page(admin, view).expect(200)).text;
      const at = html.indexOf('data-board-totals');
      assert.ok(at > html.indexOf('id="problems-title"'), `${view}: below the list`);
      assert.match(html.slice(at), new RegExp(`data-total="committed">${totals.committedText.replace('$', '\\$')}<`));
    }
  });

  test('no rendered board page links to /admin/board?… or to the bare /admin/board', async () => {
    const p = await problem();
    const app = await application(p.id);
    await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
    const { milestoneId } = await board.addMilestone(app.id, { title: 'Links', dueOn: '2030-01-01', amountUsd: '5' }, { user: admin.user });
    const archived = await problem({ status: 'archived' });
    for (const who of [admin]) {
      for (const url of [
        '/admin',
        '/admin/board/problems',
        '/admin/board/problems?show=archived',
        '/admin/board/problems?select=1',
        `/admin/board/problems/${p.id}`,
        `/admin/board/problems/${archived.id}`,
        `/admin/board/applications/${app.id}`,
        `/admin/board/applications/${app.id}/milestones/${milestoneId}/edit`,
        `/admin/activity?type=application`,
      ]) {
        const res = await page(who, url).expect(200);
        assert.doesNotMatch(res.text, /["'](\/admin\/board(\?[^"']*)?)["']/, `${url} links to the removed list`);
      }
    }
  });
});

// ---------------------------------------------------------------------------------

// R29's status flow: draft, open, closed, archived. Each row offers only the next
// sensible step, bulk actions skip problems they do not fit (with the reason), and
// every change is audited. The security test is the important one: Archive then
// Unarchive must never turn a private draft into a public page without the checks
// Publish makes (a criterion and application dates).
describe('R29: Open problems', () => {
  test('a new problem offers Draft, Open and Closed, never Archived; the edit form keeps Archived', async () => {
    const fresh = await page(admin, '/admin/board/problems/new').expect(200);
    for (const s of ['draft', 'open', 'closed']) assert.match(fresh.text, new RegExp(`id="problem-status-${s}" name="status" value="${s}"`));
    assert.doesNotMatch(fresh.text, /value="archived"/);

    const fields = { title: unique('No archive'), summary: 'S.', details: 'D.', pillarId: String(pillarId) };
    const refused = await form(admin, '/admin/board/problems', { ...fields, status: 'archived' }).expect(422);
    assert.match(refused.text, /A new problem can’t be archived/);
    assert.equal(await db('open_problems').where({ title: fields.title }).first(), undefined, 'nothing saved');
    await assert.rejects(board.createProblem({ ...fields, status: 'archived' }, { user: admin.user }), (e) => e.status === 422 && e.details?.field === 'status');

    const created = await form(admin, '/admin/board/problems', { ...fields, status: 'draft' }).expect(303);
    const id = Number(/\/admin\/board\/problems\/(\d+)/.exec(created.headers.location)[1]);
    const edit = await page(admin, `/admin/board/problems/${id}`).expect(200);
    for (const s of ['draft', 'open', 'closed', 'archived']) assert.match(edit.text, new RegExp(`id="problem-status-${s}" name="status" value="${s}"`));
    // Archive through the edit form: saved, audited.
    await form(admin, `/admin/board/problems/${id}`, { ...fields, status: 'archived' }).expect(303);
    assert.equal(await statusOf(id), 'archived');
    assert.equal((await db('audit_log').where({ action: 'board.problem_update', entity_id: String(id) })).length, 1);
  });

  test('rows: Edit for admins; draft → Publish, open → Close, closed → Reopen or Archive, archived → Unarchive', async () => {
    const draft = await problem({ status: 'draft' });
    const open = await problem({ status: 'open' });
    const closed = await problem({ status: 'closed' });
    const archived = await problem({ status: 'archived' });
    const list = (await page(admin, '/admin/board/problems').expect(200)).text;
    const buttons = (html) => [...html.matchAll(/<button type="submit" class="button button--small" aria-label="([^:"]+):/g)].map((m) => m[1]);
    assert.deepEqual(buttons(rowOf(list, draft.id)), ['Publish']);
    assert.deepEqual(buttons(rowOf(list, open.id)), ['Close']);
    assert.deepEqual(buttons(rowOf(list, closed.id)), ['Reopen', 'Archive']);
    for (const p of [draft, open, closed]) {
      assert.match(rowOf(list, p.id), new RegExp(`<a class="button button--small board-move" href="/admin/board/problems/${p.id}#details" data-problem-edit aria-label="Edit: [^"]+">Edit</a>`));
    }
    assert.equal(rowOf(list, archived.id), '', 'archived problems are not in the main list');
    const arch = (await page(admin, '/admin/board/problems?show=archived').expect(200)).text;
    assert.deepEqual(buttons(rowOf(arch, archived.id)), ['Unarchive']);
    assert.match(rowOf(arch, archived.id), /name="back" value="\/admin\/board\/problems\?show=archived"/);

    // Unarchive posts "unarchive" (the service picks closed or draft), and its confirm says
    // which: this one has no audit row and its applications opened yesterday, so closed.
    assert.match(rowOf(arch, archived.id), /name="status" value="unarchive"/);
    assert.match(rowOf(arch, archived.id), /data-confirm="Unarchive this problem\? It comes back to the list as closed, and its page shows on the website\."/);
    // Archive's confirm says what leaves the website and what does not.
    assert.match(rowOf(list, closed.id), /data-confirm="Archive this problem\? Its page leaves the website, and it moves from this list to Archived, where you can unarchive it\. Funded teams shown on the website still name it\."/);

    // D4 (R23): a Website editor and a viewer open neither view.
    for (const who of [websiteEditor, viewer]) {
      await page(who, '/admin/board/problems').expect(403);
      await page(who, '/admin/board/problems?show=archived').expect(403);
    }
  });

  test('each step is one button, audited like any problem change; publishing needs a criterion and dates', async () => {
    const p = await problem({ status: 'draft' });
    const list = await page(admin, '/admin/board/problems').expect(200);
    assert.match(list.text, new RegExp(`action="/admin/board/problems/${p.id}/status"[\\s\\S]*?name="status" value="open"[\\s\\S]*?>Publish</button>`));

    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'open' }).expect(303).expect('Location', '/admin/board/problems');
    assert.equal(await statusOf(p.id), 'open');
    const row = await db('audit_log').where({ action: 'board.problem_update', entity_id: String(p.id) }).orderBy('id', 'desc').first();
    assert.deepEqual(row.before, { status: 'draft' });
    assert.deepEqual(row.after, { status: 'open' });
    // Close, Archive, then Unarchive from the Archived view (back to closed, as it was
    // when archived, and back to that view).
    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'closed' }).expect(303);
    const archivedRes = await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'archived' }).expect(303);
    assert.equal(await statusOf(p.id), 'archived');
    const flashPage = await page(admin, archivedRes.headers.location).expect(200);
    assert.match(flashPage.text, /It is under Archived now\./);
    const unarchived = await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'unarchive', back: '/admin/board/problems?show=archived' })
      .expect(303)
      .expect('Location', '/admin/board/problems?show=archived');
    assert.equal(await statusOf(p.id), 'closed');
    assert.match((await page(admin, unarchived.headers.location).expect(200)).text, /Problem is unarchived: closed to new applications, with its page on the website\./);
    // Unarchive on a problem that is not archived changes nothing.
    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'unarchive' }).expect(303);
    assert.equal(await statusOf(p.id), 'closed');
    // `back` is only ever the list, in either view.
    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'open', back: 'https://evil.example/admin/board/problems' }).expect(303).expect('Location', '/admin/board/problems');
    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'closed', back: '/admin/team' }).expect(303).expect('Location', '/admin/board/problems');

    const bare = await problem({ status: 'draft', criteria: false });
    await assert.rejects(board.setProblemStatus(bare.id, 'open', { user: admin.user }), (e) => e.code === 'needs_criteria');
    const undated = await problem({ status: 'draft', dates: false });
    await assert.rejects(board.setProblemStatus(undated.id, 'open', { user: admin.user }), (e) => e.code === 'needs_dates');
    const refused = await form(admin, `/admin/board/problems/${undated.id}/status`, { status: 'open' }).expect(303);
    assert.equal(refused.headers.location, '/admin/board/problems');
    assert.equal(await statusOf(undated.id), 'draft');

    // A Website editor (R23) and a viewer can't post, through the screen or the service.
    for (const who of [websiteEditor, viewer]) {
      await form(who, `/admin/board/problems/${p.id}/status`, { status: 'open' }).expect(403);
      await form(who, `/admin/board/problems/${p.id}/status`, { status: 'unarchive' }).expect(403);
      await assert.rejects(board.setProblemStatus(p.id, 'open', { user: who.user }), (e) => e.status === 403);
      await assert.rejects(board.unarchiveProblem(p.id, { user: who.user }), (e) => e.status === 403);
    }
    assert.equal(await statusOf(p.id), 'closed');
  });

  test('the Archived view lists archived problems with its count; the main list leaves them out', async () => {
    const a = await problem({ status: 'archived' });
    const o = await problem({ status: 'open' });
    const total = Number((await db('open_problems').count({ n: '*' }).first()).n);
    const archivedN = Number((await db('open_problems').where({ status: 'archived' }).count({ n: '*' }).first()).n);

    const main = (await page(editor, '/admin/board/problems').expect(200)).text;
    assert.ok(ids(main, 'data-problem-id').includes(o.id));
    assert.ok(!ids(main, 'data-problem-id').includes(a.id));
    assert.match(main, new RegExp(`<h2 id="problems-title" class="board-list-title">Open problems \\(${total - archivedN}\\)</h2>`));
    assert.match(main, new RegExp(`href="/admin/board/problems" aria-current="true" data-problems-view="current">Problems \\(${total - archivedN}\\)</a>`));
    assert.match(main, new RegExp(`href="/admin/board/problems\\?show=archived" data-problems-view="archived">Archived \\(${archivedN}\\)</a>`));

    const arch = (await page(editor, '/admin/board/problems?show=archived').expect(200)).text;
    const shown = ids(arch, 'data-problem-id');
    assert.ok(shown.includes(a.id) && !shown.includes(o.id));
    assert.equal(shown.length, archivedN);
    assert.match(arch, new RegExp(`<h2 id="problems-title" class="board-list-title">Archived problems \\(${archivedN}\\)</h2>`));
    assert.match(arch, /href="\/admin\/board\/problems\?show=archived" aria-current="true"/);
    // An unknown view is the main list, never an error.
    await page(editor, '/admin/board/problems?show=nonsense').expect(200);
  });

  test('Select more: Close and Archive on the list, Unarchive in the Archived view; a Website editor has none', async () => {
    const off = (await page(admin, '/admin/board/problems').expect(200)).text;
    assert.match(off, /<a class="button select-toggle" href="\/admin\/board\/problems\?select=1"/);
    assert.match(off, /<form class="bulk-bar" id="bulk-form" method="post" action="\/admin\/board\/problems\/bulk"[^>]* hidden>/);
    const bar = (html) => /<form class="bulk-bar"[\s\S]*?<\/form>/.exec(html)[0];
    const actions = (html) => [...bar(html).matchAll(/name="action" value="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(actions(off), ['close', 'archive']);
    assert.match(bar(off), /value="archive"[^>]*data-confirm="Archive the chosen problems\?/);
    const on = (await page(admin, '/admin/board/problems?select=1').expect(200)).text;
    assert.match(on, /<input type="checkbox" class="select-box__input" name="ids" value="\d+" form="bulk-form" data-select-item><span class="visually-hidden">Choose /);
    assert.match(on, /<a class="button select-toggle" href="\/admin\/board\/problems"[^>]*><svg[\s\S]*?Done</);
    assert.deepEqual(actions((await page(admin, '/admin/board/problems?show=archived').expect(200)).text), ['unarchive']);
    const archivedOn = (await page(admin, '/admin/board/problems?show=archived&select=1').expect(200)).text;
    assert.match(bar(archivedOn), /name="back" value="\/admin\/board\/problems\?show=archived"/);

    // D4 (R23): a Website editor and a viewer can't open the list to select from it.
    await page(websiteEditor, '/admin/board/problems?select=1').expect(403);
    await page(viewer, '/admin/board/problems?select=1').expect(403);
  });

  test('bulk Close: open ones close; drafts, closed and archived ones are skipped with the reason', async () => {
    const o1 = await problem({ status: 'open' });
    const o2 = await problem({ status: 'open' });
    const d = await problem({ status: 'draft' });
    const c = await problem({ status: 'closed' });
    const res = await form(admin, '/admin/board/problems/bulk', { action: 'close', ids: [o1.id, o2.id, d.id, c.id].map(String), back: '/admin/board/problems?select=1' })
      .expect(303)
      .expect('Location', '/admin/board/problems');
    assert.deepEqual(await Promise.all([o1, o2, d, c].map((p) => statusOf(p.id))), ['closed', 'closed', 'draft', 'closed']);
    for (const p of [o1, o2]) {
      const row = await db('audit_log').where({ action: 'board.problem_update', entity_id: String(p.id) }).first();
      assert.deepEqual([row.before, row.after], [{ status: 'open' }, { status: 'closed' }]);
    }
    assert.equal((await db('audit_log').where({ action: 'board.problem_update', entity_id: String(d.id) })).length, 0);
    const next = await page(admin, res.headers.location).expect(200);
    assert.match(next.text, /2 closed\. 2 skipped: 1 still a draft, 1 already closed\./);
  });

  test('bulk Archive takes closed problems only (drafts and open ones are skipped); Unarchive brings them back closed', async () => {
    const c = await problem({ status: 'closed' });
    const d = await problem({ status: 'draft' });
    const o = await problem({ status: 'open' });
    const res = await form(admin, '/admin/board/problems/bulk', { action: 'archive', ids: [c.id, d.id, o.id].map(String) }).expect(303);
    assert.deepEqual(await Promise.all([c, d, o].map((p) => statusOf(p.id))), ['archived', 'draft', 'open']);
    assert.match((await page(admin, res.headers.location).expect(200)).text, /1 archived\. 2 skipped: 1 still a draft \(archive it from its page\), 1 still open \(close it first\)\./);
    assert.equal((await db('audit_log').where({ action: 'board.problem_update', entity_id: String(d.id) })).length, 0, 'the draft is untouched');
    const arch = ids((await page(admin, '/admin/board/problems?show=archived').expect(200)).text, 'data-problem-id');
    assert.ok(arch.includes(c.id) && !arch.includes(d.id));

    const back = await form(admin, '/admin/board/problems/bulk', { action: 'unarchive', ids: [c.id, d.id, o.id].map(String), back: '/admin/board/problems?show=archived&select=1' })
      .expect(303)
      .expect('Location', '/admin/board/problems?show=archived');
    assert.deepEqual(await Promise.all([c, d, o].map((p) => statusOf(p.id))), ['closed', 'draft', 'open']);
    assert.match((await page(admin, back.headers.location).expect(200)).text, /1 unarchived\. 2 skipped: not archived\./);
    const audit = await db('audit_log').where({ action: 'board.problem_update', entity_id: String(c.id) }).orderBy('id');
    assert.deepEqual(audit.map((r) => [r.before.status, r.after.status]), [['closed', 'archived'], ['archived', 'closed']]);
  });

  test('security: Archive then Unarchive never puts a draft on the website (no Publish step skipped)', async () => {
    // The reported path: a draft with no criteria and no dates, bulk Archive, bulk
    // Unarchive. Bulk Archive skips it now, so it stays a private draft.
    const bare = await problem({ status: 'draft', criteria: false, dates: false });
    const slugOf = async (id) => (await db('open_problems').where({ id }).first('slug')).slug;
    const apply = async (id) => request.get(`/get-involved/universities/apply/${await slugOf(id)}`);
    assert.equal((await apply(bare.id)).status, 404);
    await form(admin, '/admin/board/problems/bulk', { action: 'archive', ids: [String(bare.id)] }).expect(303);
    assert.equal(await statusOf(bare.id), 'draft');
    await form(admin, '/admin/board/problems/bulk', { action: 'unarchive', ids: [String(bare.id)] }).expect(303);
    assert.equal(await statusOf(bare.id), 'draft');
    assert.equal(await getPublicProblem(await slugOf(bare.id)), null);
    assert.equal((await apply(bare.id)).status, 404);

    // A draft archived from its edit form (which the plan keeps): Unarchive, in bulk or
    // from its row, brings it back a draft, never closed, so its page stays off the site.
    // Dated in the past, so only the audit row that archived it tells it was a draft.
    const fields = (p) => ({ title: p.title, summary: 'S.', details: 'D.', pillarId: String(pillarId), opensOn: '2026-01-01', closesOn: '2026-02-01' });
    const viaForm = await problem({ status: 'draft', criteria: false, dates: false });
    const viaRow = await problem({ status: 'draft', criteria: false, dates: false });
    for (const p of [viaForm, viaRow]) {
      await form(admin, `/admin/board/problems/${p.id}`, { ...fields(p), status: 'archived' }).expect(303);
      assert.equal(await statusOf(p.id), 'archived');
    }
    const arch = (await page(admin, '/admin/board/problems?show=archived').expect(200)).text;
    assert.match(rowOf(arch, viaRow.id), /comes back as a draft and stays off the website/);
    const bulk = await form(admin, '/admin/board/problems/bulk', { action: 'unarchive', ids: [String(viaForm.id)], back: '/admin/board/problems?show=archived' }).expect(303);
    assert.match((await page(admin, bulk.headers.location).expect(200)).text, /1 unarchived\. 1 came back as a draft: it was not on the website when it was archived, so it stays off the website\./);
    const row = await form(admin, `/admin/board/problems/${viaRow.id}/status`, { status: 'unarchive' }).expect(303);
    assert.match((await page(admin, row.headers.location).expect(200)).text, /Problem is unarchived as a draft: it was not on the website when it was archived, so it stays off the website\./);
    for (const p of [viaForm, viaRow]) {
      assert.equal(await statusOf(p.id), 'draft');
      assert.equal(await getPublicProblem(await slugOf(p.id)), null, `problem ${p.id} has no public page`);
      assert.equal((await apply(p.id)).status, 404);
      const last = await db('audit_log').where({ action: 'board.problem_update', entity_id: String(p.id) }).orderBy('id', 'desc').first();
      assert.deepEqual([last.before, last.after], [{ status: 'archived' }, { status: 'draft' }]);
    }

    // A problem that was on the website comes back closed, its page with it.
    const pub = await problem({ status: 'closed' });
    await form(admin, `/admin/board/problems/${pub.id}/status`, { status: 'archived' }).expect(303);
    assert.equal(await getPublicProblem(await slugOf(pub.id)), null, 'archived: no page');
    assert.deepEqual(await board.unarchiveProblem(pub.id, { user: admin.user }), { changed: true, status: 'closed' });
    assert.ok(await getPublicProblem(await slugOf(pub.id)), 'closed again: its page is back');

    // With no audit row (seeded or older data): teams applied or its applications
    // opened → closed; neither → draft.
    const seededOpened = await problem({ status: 'archived' });
    const seededApplied = await problem({ status: 'archived', dates: false });
    await application(seededApplied.id);
    const seededNever = await problem({ status: 'archived', dates: false });
    const seededFuture = await problem({ status: 'archived', dates: false });
    await db('open_problems').where({ id: seededFuture.id }).update({ applications_open_at: db.raw("now() + interval '10 days'"), applications_close_at: db.raw("now() + interval '40 days'") });
    const statuses = await board.unarchiveStatuses([seededOpened.id, seededApplied.id, seededNever.id, seededFuture.id]);
    assert.deepEqual([seededOpened, seededApplied, seededNever, seededFuture].map((p) => statuses.get(p.id)), ['closed', 'closed', 'draft', 'draft']);
    assert.deepEqual(await board.unarchiveProblem(seededNever.id, { user: admin.user }), { changed: true, status: 'draft' });
    await assert.rejects(board.unarchiveProblem(seededNever.id, { user: admin.user }), (e) => e.status === 409 && e.code === 'status_not_allowed' && e.details.status === 'draft');
  });

  test('bulk refusals: role, CSRF, unknown action, bad or too many ids, a missing problem; nothing changes', async () => {
    const o = await problem({ status: 'open' });
    // A Website editor (R23) and a viewer: 403 before any item runs.
    await form(websiteEditor, '/admin/board/problems/bulk', { action: 'close', ids: [String(o.id)] }).expect(403);
    await form(viewer, '/admin/board/problems/bulk', { action: 'close', ids: [String(o.id)] }).expect(403);
    // No CSRF token.
    await request.post('/admin/board/problems/bulk').set('Cookie', admin.cookie).type('form').send({ action: 'close', ids: [String(o.id)] }).expect(403);
    // An action this list does not have (Delete is Projects' only) and nonsense.
    await form(admin, '/admin/board/problems/bulk', { action: 'delete', ids: [String(o.id)] }).expect(422);
    await form(admin, '/admin/board/problems/bulk', { action: 'publish', ids: [String(o.id)] }).expect(422);
    await form(admin, '/admin/board/problems/bulk', { ids: [String(o.id)] }).expect(422);
    // Ids that are not ids, and more than 100.
    await form(admin, '/admin/board/problems/bulk', { action: 'close', ids: ['1 or 1=1'] }).expect(422);
    await form(admin, '/admin/board/problems/bulk', { action: 'close', ids: ['-1'] }).expect(422);
    await form(admin, '/admin/board/problems/bulk', { action: 'close', ids: Array.from({ length: 101 }, (_, i) => String(i + 1)) }).expect(422);
    assert.equal(await statusOf(o.id), 'open');
    // Nothing chosen: back to the list with a message.
    const empty = await form(admin, '/admin/board/problems/bulk', { action: 'close' }).expect(303).expect('Location', '/admin/board/problems');
    assert.match((await page(admin, empty.headers.location)).text, /Choose at least one problem first\./);
    // A problem that does not exist is skipped; duplicates count once; the real one closes.
    const res = await form(admin, '/admin/board/problems/bulk', { action: 'close', ids: [String(o.id), String(o.id), '99999999'] }).expect(303);
    assert.equal(await statusOf(o.id), 'closed');
    assert.match((await page(admin, res.headers.location)).text, /1 closed\. 1 skipped: that problem was not found\./);
    assert.equal((await db('audit_log').where({ action: 'board.problem_update', entity_id: String(o.id) })).length, 1);
    // `back` never leaves the list.
    await form(admin, '/admin/board/problems/bulk', { action: 'close', ids: [String(o.id)], back: '//evil.example/admin/board/problems' }).expect(303).expect('Location', '/admin/board/problems');
  });

  test('setProblemStatus `from`: refused under the lock with the status, so nothing changes', async () => {
    const d = await problem({ status: 'draft' });
    await assert.rejects(board.setProblemStatus(d.id, 'closed', { user: admin.user, from: ['open'] }), (e) => e.status === 409 && e.code === 'status_not_allowed' && e.details.status === 'draft');
    assert.equal(await statusOf(d.id), 'draft');
    assert.deepEqual(await board.setProblemStatus(d.id, 'archived', { user: admin.user, from: ['draft', 'closed'] }), { changed: true });
  });
});
