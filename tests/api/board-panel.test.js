// University board in the redesigned admin (brief §2.7, "copy it over"): the
// Applications tab's chips (New, Scoring, Funded, Declined, Finished work), the panel
// beside the list (?app=), forms in the panel coming back to the list (returnTo, only
// /admin/board addresses), the board's count (sidebar badge and tab), and Publish /
// Close / Reopen / Archive / Back to draft on the Open problems tab.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const board = await import('../../src/services/board.js');
const { setSetting } = await import('../../src/services/settings.js');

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

async function problem({ status = 'open', funding = 1500, dates = true, criteria = true } = {}) {
  const [p] = await db('open_problems')
    .insert({
      slug: unique('problem'),
      title: unique('Panel problem'),
      summary: 'A test problem.',
      details: 'Details.',
      pillar_id: pillarId,
      funding_available_usd: funding,
      applications_open_at: dates ? db.raw("now() - interval '1 day'") : null,
      applications_close_at: dates ? db.raw("now() + interval '30 days'") : null,
      status,
    })
    .returning('id');
  let c1 = null;
  if (criteria) [{ id: c1 }] = await db('rubric_criteria').insert({ problem_id: p.id, name: 'Understands the problem', weight: 1, max_score: 5, sort_order: 1 }).returning('id');
  return { id: p.id, c1 };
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

const ids = (html) => [...html.matchAll(/data-application-id="(\d+)"/g)].map((m) => Number(m[1]));

before(async () => {
  ({ id: pillarId } = await db('pillars').orderBy('id').first('id'));
  // Final polish R23: the Website editor opens only the Website now; the board's reviewer
  // here is an admin, and websiteEditor checks the refusals.
  [admin, editor, viewer, websiteEditor] = await Promise.all([session(['admin']), session(['admin']), session(['viewer']), session(['editor'])]);
});

describe('Applications: chips, list and panel', () => {
  test('each chip shows exactly its applications; Finished work is every submission', async () => {
    const p = await problem();
    const free = await problem({ funding: null });
    const fresh = await application(p.id);
    const scoring = await application(p.id, { status: 'under_review' });
    const funded = await application(p.id, { status: 'approved', decided_at: new Date() });
    const done = await application(p.id, { status: 'completed', decided_at: new Date() });
    const declined = await application(p.id, { status: 'declined', decided_at: new Date(), decision_note: 'Not this time.' });
    const withdrawn = await application(p.id, { status: 'withdrawn' });
    const work = await application(free.id, { kind: 'submission', team_size: null, requested_amount_usd: null, proposed_start: null, proposed_end: null, status: 'approved', decided_at: new Date() });
    const mine = [fresh, scoring, funded, done, declined, withdrawn, work].map((a) => a.id);
    const shown = async (stage) => ids((await page(admin, `/admin/board?stage=${stage}`).expect(200)).text).filter((id) => mine.includes(id)).sort((a, b) => a - b);
    const sorted = (...xs) => xs.map((x) => x.id).sort((a, b) => a - b);
    assert.deepEqual(await shown('new'), sorted(fresh));
    assert.deepEqual(await shown('scoring'), sorted(scoring));
    assert.deepEqual(await shown('funded'), sorted(funded, done));
    assert.deepEqual(await shown('declined'), sorted(declined, withdrawn));
    assert.deepEqual(await shown('finished'), sorted(work));
    const all = await page(admin, '/admin/board').expect(200);
    for (const label of ['All', 'New', 'Scoring', 'Funded', 'Declined', 'Finished work']) assert.match(all.text, new RegExp(`class="chip"[^>]*>${label}</a>`));
    assert.match(all.text, /class="chip" href="\/admin\/board" aria-current="true">All</);
    const chip = await page(admin, '/admin/board?stage=funded').expect(200);
    assert.match(chip.text, /href="\/admin\/board\?stage=funded" aria-current="true">Funded</);
    // An unknown chip is ignored, never an error.
    await page(admin, '/admin/board?stage=nonsense').expect(200);
  });

  test('?app= opens the panel: proposal, contact, team, request, score inputs, Fund / Decline for admins', async () => {
    const p = await problem();
    const app = await application(p.id);
    const res = await page(admin, `/admin/board?app=${app.id}`).expect(200);
    const panel = /<section class="split__detail[\s\S]*?<\/section>/.exec(res.text)[0];
    assert.match(panel, new RegExp(`id="application-title"[^>]*>${app.team}`));
    assert.match(panel, /Lina Park · <a href="mailto:lina-/);
    assert.match(panel, /4 students, BYU Marriott School/);
    assert.match(panel, /\$2,500/);
    assert.match(panel, /We will track clean water use\./);
    assert.doesNotMatch(panel, /Second paragraph/, 'only the first paragraph in the panel');
    assert.match(panel, new RegExp(`id="panel-score-${p.c1}" name="score_${p.c1}" type="number" min="0" max="5"`));
    // One click decides and emails the team: each button asks first (shell's [data-confirm]).
    assert.match(panel, /name="decision" value="approve" data-confirm="Fund [^"]+\? The team is emailed straight away[^"]*"[^>]*>Fund</);
    assert.match(panel, /name="decision" value="decline" data-confirm="Decline [^"]+\?[^"]*"[^>]*>Decline</);
    assert.match(panel, new RegExp(`href="/admin/board/applications/${app.id}">Open the full page`));
    assert.match(res.text, new RegExp(`href="/admin/board\\?app=${app.id}#application"[^>]*aria-current="true"`));

    // A Website editor does not open the board (R23).
    await page(websiteEditor, `/admin/board?app=${app.id}`).expect(403);

    // The panel alone, for split-panel.js: no layout, never cached.
    const frag = await page(admin, `/admin/board/applications/${app.id}/panel`).expect(200);
    assert.doesNotMatch(frag.text, /<html/);
    assert.match(frag.text, /id="application-title"/);
    assert.match(frag.headers['cache-control'], /no-store/);
    await page(admin, '/admin/board/applications/99999999/panel').expect(404);
    await page(viewer, `/admin/board/applications/${app.id}/panel`).expect(403);

    // A submission says no funding was asked and offers Accept.
    const free = await problem({ funding: null });
    const work = await application(free.id, { kind: 'submission', team_size: null, requested_amount_usd: null, proposed_start: null, proposed_end: null });
    const w = await page(admin, `/admin/board?app=${work.id}`).expect(200);
    assert.match(w.text, /Finished work: no funding asked/);
    assert.match(w.text, /name="decision" value="approve" data-confirm="Accept [^"]+"[^>]*>Accept</);

    // A missing application: the list still shows, with a plain line in the panel.
    const gone = await page(admin, '/admin/board?app=99999999').expect(200);
    assert.match(gone.text, /That application was not found\./);
  });

  test('forms in the panel come back to the list; returnTo only ever points at the board', async () => {
    const p = await problem();
    const app = await application(p.id);
    const back = `/admin/board?stage=new&app=${app.id}`;
    const r = await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', recommendation: 'fund', intent: 'submit', returnTo: back }).expect(303);
    assert.equal(r.headers.location, `${back}#application`);
    const r2 = await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', recommendation: 'fund', intent: 'submit', returnTo: 'https://evil.example/admin/board' }).expect(303);
    assert.equal(r2.headers.location, `/admin/board/applications/${app.id}#your-review`);
    const r3 = await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', recommendation: 'fund', intent: 'submit', returnTo: '/admin/team' }).expect(303);
    assert.equal(r3.headers.location, `/admin/board/applications/${app.id}#your-review`);

    // Decline without a note: refused on the full page, as before.
    const bad = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline', note: '', returnTo: back }).expect(422);
    assert.match(bad.text, /Write a short note for the team/);
    const ok = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline', note: 'Not this round.', returnTo: back }).expect(303);
    assert.equal(ok.headers.location, `${back}#application`);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'declined');
  });
});

describe('the board’s count (sidebar badge and Applications tab)', () => {
  test('new (submitted) applications for everyone who sees the board; examples follow the setting', async () => {
    await db('applications').where({ status: 'submitted' }).update({ status: 'withdrawn' });
    const p = await problem();
    await application(p.id);
    await application(p.id, { is_example: true });
    assert.equal(await board.boardBadgeCount(viewer.user), 0);
    assert.equal(await board.boardBadgeCount(editor.user), 2);
    assert.equal(await board.boardBadgeCount(admin.user), 2);
    // A progress report waiting does not add to the count (amendment I2): the waiting line says it.
    const funded = await application(p.id);
    await board.decideApplication(funded.id, { decision: 'approve' }, { user: admin.user });
    const { milestoneId } = await board.addMilestone(funded.id, { title: 'Report', dueOn: '2030-01-01', amountUsd: '5' }, { user: admin.user });
    await db('progress_reports').insert({ milestone_id: milestoneId, body: 'Progress.' });
    await db('milestones').where({ id: milestoneId }).update({ status: 'report_submitted' });
    assert.equal(await board.boardBadgeCount(editor.user), 2);
    assert.equal(await board.boardBadgeCount(admin.user), 2);
    // The reports filter finds the application with a report waiting.
    const list = await page(admin, '/admin/board?stage=funded&reports=1').expect(200);
    assert.deepEqual(ids(list.text), [funded.id]);
    // Examples drop out while example data is hidden.
    await setSetting('show_example_data', false, null);
    try {
      assert.equal(await board.boardBadgeCount(editor.user), 1);
    } finally {
      await setSetting('show_example_data', true, null);
    }
    const tab = await page(editor, '/admin/board').expect(200);
    assert.match(tab.text, /class="tabs__tab" href="\/admin\/board" aria-current="page">Applications ?<span class="tabs__count" aria-hidden="true">2<\/span>/);
  });
});

describe('Open problems: Publish, Close, Reopen, Archive, Back to draft', () => {
  test('each step is one button, audited like any problem change; publishing needs a criterion and dates', async () => {
    const p = await problem({ status: 'draft' });
    const list = await page(admin, '/admin/board/problems').expect(200);
    assert.match(list.text, new RegExp(`action="/admin/board/problems/${p.id}/status"[\\s\\S]*?name="status" value="open"[\\s\\S]*?>Publish</button>`));
    assert.match(list.text, /class="tabs__tab" href="\/admin\/board\/problems" aria-current="page">Open problems</);

    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'open' }).expect(303).expect('Location', '/admin/board/problems');
    assert.equal((await db('open_problems').where({ id: p.id }).first('status')).status, 'open');
    const row = await db('audit_log').where({ action: 'board.problem_update', entity_id: String(p.id) }).orderBy('id', 'desc').first();
    assert.deepEqual(row.before, { status: 'draft' });
    assert.deepEqual(row.after, { status: 'open' });
    for (const status of ['closed', 'archived', 'draft']) {
      await form(admin, `/admin/board/problems/${p.id}/status`, { status }).expect(303);
      assert.equal((await db('open_problems').where({ id: p.id }).first('status')).status, status);
    }

    const bare = await problem({ status: 'draft', criteria: false });
    await assert.rejects(board.setProblemStatus(bare.id, 'open', { user: admin.user }), (e) => e.code === 'needs_criteria');
    const undated = await problem({ status: 'draft', dates: false });
    await assert.rejects(board.setProblemStatus(undated.id, 'open', { user: admin.user }), (e) => e.code === 'needs_dates');
    const refused = await form(admin, `/admin/board/problems/${undated.id}/status`, { status: 'open' }).expect(303);
    assert.equal(refused.headers.location, '/admin/board/problems');
    assert.equal((await db('open_problems').where({ id: undated.id }).first('status')).status, 'draft');

    // A Website editor (R23) and a viewer can't open the problems or post.
    await page(websiteEditor, '/admin/board/problems').expect(403);
    await form(websiteEditor, `/admin/board/problems/${p.id}/status`, { status: 'open' }).expect(403);
    await assert.rejects(board.setProblemStatus(p.id, 'open', { user: websiteEditor.user }), (e) => e.status === 403);
  });
});
