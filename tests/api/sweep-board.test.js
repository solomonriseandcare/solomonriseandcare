// Regression tests for the overnight sweep's University board findings (fix(board)
// commits, 2026-12-02). Each test failed before its fix:
//   F1  an email to the team that did not go out (no address, SES not ready) used to
//       replace the team's link anyway, and the 24-hour cooldown then kept "Email me a
//       new link" from sending one;
//   F2  two "Add the project and link it" posts at once made two projects;
//   F3  Publish or Reopen after the closing day said "open" while the website took no
//       applications;
//   F4  a score saved while an admin lowered the criterion's maximum stayed above it;
//   F5  a report review and a team's re-post took the same two row locks in opposite
//       orders and could deadlock (40P01, an error page);
//   F6  a refused post on the application page whose form was no longer drawn (the
//       state changed) came back as a 409 page with no message;
//   F7  a lead contact with no email address drew an empty, nameless mailto: link.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const board = await import('../../src/services/board.js');
const portal = await import('../../src/services/portal.js');
const { setEmailTransportForTests } = await import('../../src/services/email.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}-${randomBytes(2).toString('hex')}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles, { displayName: `Sweep ${roles.join(' ')} ${++seq}` });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles, displayName: `Sweep ${roles.join(' ')}` } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

const today = async () => (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

let pillarId;
let admin;

/** An open problem with one criterion (weight 2, out of 5); `closesIn` is an SQL interval. */
async function problemWithRubric({ closesIn = '30 days', status = 'open' } = {}) {
  const [p] = await db('open_problems')
    .insert({
      slug: unique('problem'),
      title: `Sweep problem ${seq}`,
      summary: 's',
      details: 'd',
      pillar_id: pillarId,
      applications_open_at: db.raw("now() - interval '40 days'"),
      applications_close_at: db.raw(`now() + interval '${closesIn}'`),
      status,
    })
    .returning('id');
  const [c] = await db('rubric_criteria').insert({ problem_id: p.id, name: 'Fit', weight: 2, max_score: 5, sort_order: 1 }).returning('id');
  return { id: p.id, criterionId: c.id };
}

/** An application whose current link is `token`, issued three days ago. */
async function application(problemId, { email = `${unique('lead')}@example.org`, status } = {}) {
  const [record] = await db('crm_records').insert({ display_name: unique('U'), record_kind: 'organization', relationship_type: 'university', country_code: 'US' }).returning('id');
  const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Ana Lead', email, is_primary: true }).returning('id');
  const { token, hash } = portal.newToken();
  const [a] = await db('applications')
    .insert({
      problem_id: problemId,
      record_id: record.id,
      contact_id: contact.id,
      team_name: unique('Team'),
      university_name: 'U',
      program: 'IS',
      team_size: 4,
      proposal_summary: 'p',
      requested_amount_usd: 1500,
      proposed_start: '2027-01-01',
      proposed_end: '2027-06-01',
      access_token_hash: hash,
      // A link expires 90 days after it is issued, so this one is three days old: past
      // requestNewLink's 24-hour cooldown.
      access_token_expires_at: db.raw("now() + interval '87 days'"),
      ...(status ? { status } : {}),
    })
    .returning('id');
  return { id: a.id, token, contactId: contact.id, email };
}

before(async () => {
  ({ id: pillarId } = await db('pillars').orderBy('id').first('id'));
  admin = await session(['admin']);
});

after(() => setEmailTransportForTests());

// ---------------------------------------------------------------------------------

describe('F1: an email to the team that did not go out leaves the team’s link working', () => {
  test('no address on file: the old link still opens the page, and a new one can be asked for', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await db('crm_contacts').where({ id: app.contactId }).update({ email: null });
    const out = await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
    assert.equal(out.email.status, 'failed');
    assert.equal(out.email.error, board.NO_TEAM_ADDRESS);
    assert.deepEqual(await portal.findByToken(app.token), { state: 'valid', applicationId: app.id });
    // Staff add the address back, as the flash says; "Email me a new link" then sends one.
    await db('crm_contacts').where({ id: app.contactId }).update({ email: app.email });
    const { count } = await portal.requestNewLink({ token: app.token, email: app.email });
    assert.equal(count, 1);
  });

  test('SES not ready (held): the old link is put back', async () => {
    setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        send: async () => {
          const e = new Error('Email address is not verified.');
          e.name = 'MessageRejected';
          throw e;
        },
      },
    });
    try {
      const p = await problemWithRubric();
      const app = await application(p.id, { email: `${unique('lead')}@university-test.edu` });
      const out = await board.decideApplication(app.id, { decision: 'decline', note: 'Not this time.' }, { user: admin.user });
      assert.equal(out.email.status, 'held');
      assert.equal((await portal.findByToken(app.token)).state, 'valid');
    } finally {
      setEmailTransportForTests();
    }
  });

  test('an email that went out still replaces the link (DECISIONS §38)', async () => {
    const sent = [];
    setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: 'sweep-1' }) } });
    try {
      const p = await problemWithRubric();
      const app = await application(p.id, { email: `${unique('lead')}@university-test.edu` });
      const out = await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
      assert.equal(out.email.status, 'sent');
      assert.equal((await portal.findByToken(app.token)).state, 'unknown');
      const token = /\/get-involved\/universities\/my\/([A-Za-z0-9_-]+)/.exec(sent[0].Content.Simple.Body.Text.Data)?.[1];
      assert.deepEqual(await portal.findByToken(token), { state: 'valid', applicationId: app.id });
    } finally {
      setEmailTransportForTests();
    }
  });
});

// ---------------------------------------------------------------------------------

describe('F2: "Add the project and link it" twice at once', () => {
  test('one project is made and linked; the other post is refused with 409', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
    const [type] = await db('project_types').orderBy('sort_order').limit(1).select('id');
    const [province] = await db('provinces').orderBy('name').limit(1).select('id');
    const name = unique('Race project');
    const input = { name, projectTypeId: String(type.id), provinceId: String(province.id), areaLabel: 'Auki area, Malaita', startDate: '2027-01-01', endDate: '' };
    const results = await Promise.allSettled([
      board.createProjectForApplication(app.id, { ...input }, { user: admin.user }),
      board.createProjectForApplication(app.id, { ...input, name: `${name}-b` }, { user: admin.user }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, `one post makes the project: ${results.map((r) => r.reason?.code ?? r.status).join(', ')}`);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);
    assert.equal(rejected[0].reason.code, 'already_linked');
    const made = await db('projects').where('name', 'like', `${name}%`).select('id');
    assert.equal(made.length, 1, 'no second, unlinked project');
    const linked = (await db('applications').where({ id: app.id }).first('project_id')).project_id;
    assert.equal(linked, fulfilled[0].value.projectId);
    assert.equal(linked, made[0].id);
    // The link is audited as before.
    const rows = await db('audit_log').where({ action: 'board.application_link_project', entity_id: String(app.id) });
    assert.equal(rows.length, 1);

    // The refused post (what the browser shows after a double click) goes back to the
    // Project section with the reason, rather than redrawing the new-project form.
    const again = await form(admin, `/admin/board/applications/${app.id}/new-project`, { ...input, name: `${name}-c` }).expect(303);
    assert.equal(again.headers.location, `/admin/board/applications/${app.id}#project`);
    const next = await page(admin, `/admin/board/applications/${app.id}`).expect(200);
    assert.match(next.text, /class="toast__text">This team is already linked to a project\./);
    assert.equal((await db('projects').where('name', 'like', `${name}%`)).length, 1);
  });
});

// ---------------------------------------------------------------------------------

describe('F3: opening a problem after its closing day is refused', () => {
  test('Reopen after the closing day: 422, the problem stays closed, the list says why', async () => {
    const p = await problemWithRubric({ closesIn: '-2 days', status: 'closed' });
    await assert.rejects(board.setProblemStatus(p.id, 'open', { user: admin.user }), (e) => e.status === 422 && e.code === 'closing_day_passed');
    assert.equal((await db('open_problems').where({ id: p.id }).first('status')).status, 'closed');
    await form(admin, `/admin/board/problems/${p.id}/status`, { status: 'open' }).expect(303);
    const list = await page(admin, '/admin/board/problems').expect(200);
    assert.match(list.text, /closing day has passed/);
    assert.doesNotMatch(list.text, /Problem is now open for applications/);
    // A problem whose closing day is ahead still reopens.
    const ahead = await problemWithRubric({ status: 'closed' });
    assert.deepEqual(await board.setProblemStatus(ahead.id, 'open', { user: admin.user }), { changed: true });
  });

  test('the edit form: changing to Open needs a later closing day; an open problem past its day still saves', async () => {
    const t = await today();
    const fields = { title: unique('Edit form problem'), summary: 'Short.', details: 'Long.', pillarId: String(pillarId), opensOn: addDays(t, -40), closesOn: addDays(t, -2) };
    const p = await problemWithRubric({ closesIn: '-2 days', status: 'closed' });
    await assert.rejects(board.updateProblem(p.id, { ...fields, status: 'open' }, { user: admin.user }), (e) => e.status === 422 && e.code === 'closing_day_passed' && e.details?.field === 'closesOn');
    assert.equal((await db('open_problems').where({ id: p.id }).first('status')).status, 'closed');
    // With a later closing day it opens.
    assert.deepEqual(await board.updateProblem(p.id, { ...fields, closesOn: addDays(t, 7), status: 'open' }, { user: admin.user }), { changed: true });
    // An open problem past its closing day (the normal state: problems close on their
    // own, DECISIONS §36) can still be edited.
    const open = await problemWithRubric({ closesIn: '-2 days', status: 'open' });
    assert.deepEqual(await board.updateProblem(open.id, { ...fields, title: unique('Renamed'), status: 'open' }, { user: admin.user }), { changed: true });
  });
});

// ---------------------------------------------------------------------------------

describe('F4: a score saved while the maximum is lowered', () => {
  test('is checked against the new maximum and refused', async () => {
    const p = await problemWithRubric();
    const [c] = await db('rubric_criteria').insert({ problem_id: p.id, name: 'Ten', weight: 1, max_score: 10, sort_order: 2 }).returning('id');
    await db('rubric_criteria').where({ id: p.criterionId }).delete();
    const app = await application(p.id);
    // updateCriterion's own steps, held open before its COMMIT: lock the criterion, read
    // the highest score (none yet), lower the maximum to 5.
    const t1 = await db.transaction();
    let saving;
    try {
      await t1('rubric_criteria').where({ id: c.id }).forUpdate().first();
      const { highest } = await t1('review_scores').where({ criterion_id: c.id }).max('score as highest').first();
      assert.equal(highest, null);
      await t1('rubric_criteria').where({ id: c.id }).update({ max_score: 5 });
      saving = board.saveReview(app.id, { [`score_${c.id}`]: '8', recommendation: 'fund', submit: '1' }, { user: admin.user }).then(
        (v) => ({ ok: v }),
        (e) => ({ err: e }),
      );
      await sleep(300);
      await t1.commit();
    } catch (err) {
      await t1.rollback().catch(() => {});
      throw err;
    }
    const out = await saving;
    assert.ok(out.err, 'the 8 is refused');
    assert.equal(out.err.name, 'ZodError');
    assert.ok(out.err.issues.some((i) => i.path[0] === `score_${c.id}` && /from 0 to 5/.test(i.message)));
    assert.equal(await db('review_scores').where({ criterion_id: c.id }).first('score'), undefined);
  });
});

// ---------------------------------------------------------------------------------

describe('F5: a report review and a team’s re-post at the same moment', () => {
  test('both finish, one after the other (no deadlock)', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id, { status: 'approved' });
    const [m] = await db('milestones').insert({ application_id: app.id, seq: 1, title: 'M1', due_date: '2027-01-01', amount_usd: 10, status: 'report_submitted' }).returning('id');
    const [r] = await db('progress_reports').insert({ milestone_id: m.id, body: 'Done.' }).returning('id');
    // Hold the application row: the team's re-post takes the milestone, then waits here
    // (it reads the application FOR SHARE) before it reaches the report.
    const t0 = await db.transaction();
    let team;
    let review;
    try {
      await t0('applications').where({ id: app.id }).forUpdate().first('id');
      team = portal.submitProgressReport(app.id, m.id, { body: 'Done.' }).then((v) => v.status, (e) => e.code ?? e.message);
      await sleep(200);
      // The admin's review starts while the team holds the milestone.
      review = board.reviewProgressReport(r.id, { decision: 'accept' }, { user: admin.user }).then((v) => v.decision, (e) => e.code ?? e.message);
      await sleep(200);
      await t0.commit();
    } catch (err) {
      await t0.rollback().catch(() => {});
      throw err;
    }
    const [teamOut, reviewOut] = await Promise.all([team, review]);
    assert.notEqual(teamOut, '40P01');
    assert.notEqual(reviewOut, '40P01');
    // The team's identical re-post is already received; the review then accepts it.
    assert.equal(teamOut, 'unchanged');
    assert.equal(reviewOut, 'accept');
    assert.equal((await db('milestones').where({ id: m.id }).first('status')).status, 'approved');
  });
});

// ---------------------------------------------------------------------------------

describe('F6: a refused post whose form is no longer drawn says why', () => {
  test('cancelling a milestone whose funds were released: 409 with the reason in an alert', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id, { status: 'approved' });
    const [m] = await db('milestones')
      .insert({ application_id: app.id, seq: 1, title: 'Paid one', due_date: '2027-01-01', amount_usd: 10, status: 'funds_released', released_at: db.fn.now(), release_reference: 'TT-1' })
      .returning('id');
    const res = await form(admin, `/admin/board/applications/${app.id}/milestones/${m.id}/cancel`, {}).expect(409);
    assert.match(res.text, /role="alert"[^>]*>\s*<div class="toast toast--error"[^>]*>\s*<p class="toast__text">The funds for this milestone were released, so it can’t be cancelled\.<\/p>/);
    assert.equal((await db('milestones').where({ id: m.id }).first('status')).status, 'funds_released');
  });

  test('a second decision: 409 with the reason in an alert', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
    const res = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline', note: 'Changed my mind.' }).expect(409);
    assert.match(res.text, /class="toast__text">A decision has already been made on this application/);
    // The message is shown once, on this page only.
    const next = await page(admin, `/admin/board/applications/${app.id}`).expect(200);
    assert.doesNotMatch(next.text, /A decision has already been made on this application/);
  });
});

// ---------------------------------------------------------------------------------

describe('F7: a lead contact with no email address', () => {
  test('no empty mailto: link; the page says the address is missing', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await db('crm_contacts').where({ id: app.contactId }).update({ email: null });
    const res = await page(admin, `/admin/board/applications/${app.id}`).expect(200);
    assert.doesNotMatch(res.text, /href="mailto:"/);
    assert.match(res.text, /No email address on file/);
    // With an address the link is there as before.
    await db('crm_contacts').where({ id: app.contactId }).update({ email: app.email });
    const withAddress = await page(admin, `/admin/board/applications/${app.id}`).expect(200);
    assert.match(withAddress.text, new RegExp(`<a href="mailto:${app.email}">${app.email}</a>`));
  });
});
