// The university board's staff half (§9.10), §21.1 #4 and the phase 7 rules:
//   - role limits (§4, narrowed by final polish D4/R23): only admins open the board,
//     score and decide; a Website editor or a viewer can't open it at all;
//   - a conflict of interest blocks scoring (§4 note 2), through the screens, the
//     service and the schema's own triggers (the Data screen's path);
//   - the weighted score: each review's weighted share of the maximum, averaged over
//     submitted reviews only, shown once one review is submitted;
//   - decisions: admin only, once, emailed with a fresh portal link, on the CRM record;
//   - milestones: planned → report_due (the daily job, 14 days ahead, and at save time)
//     → report_submitted → approved → funds_released, or cancelled; committed vs
//     released; progress reports accepted or sent back;
//   - open problems and rubrics; the waiting line on Open problems (DECISIONS §62, on
//     the Applications list until final polish R28) and each problem's own list of its
//     applications agree; every change is audited;
//   - final polish R55: the board's CRM lines are flagged board_only.

// What the board is: universities apply to solve an "open problem" SRCA posts
// (open_problems). Admins score each application against the problem's rubric
// (rubric_criteria, review_scores), decide, then fund the work in milestones, each
// released after the team's progress report is accepted. Teams use a private portal
// reached by an emailed link; only a hash of that link's token is stored.
//
// Set-up: one database for the file (plain seed). Sessions come from signedInCookie().
// Applications are inserted straight into the tables as the public form would store
// them (the form itself is tested with the portal). Board emails go through the
// normal email service: in EMAIL_MODE=log they are only written to email_log (status
// 'logged'), which tests read; tests that need the link inside an email swap in a fake
// SES client. The after() hook restores the email transport and the example-data
// setting. Nothing leaves the machine (scripts/offline.mjs).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const board = await import('../../src/services/board.js');
const { loadJobs, runJobNow, listJobs } = await import('../../src/jobs.js');
const { setSetting } = await import('../../src/services/settings.js');
const { findByToken } = await import('../../src/services/portal.js');
const { setEmailTransportForTests } = await import('../../src/services/email.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}-${randomBytes(2).toString('hex')}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles, { displayName: `Board ${roles.join(' ')} ${++seq}` });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles, displayName: `Board ${roles.join(' ')}` } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

// "Today" as the database sees it (srca_today(), the staff day), so date maths in
// these tests agrees with the service's own.
const today = async () => (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const auditRows = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) });

let pillarId;
let admin;
let admin2;
// Names kept from before final polish R23: `editor` and `editor2` are admins now (only
// admins score), and `websiteEditor` is the real editor role, used to check refusals.
let editor;
let websiteEditor;
let editor2;
let viewer;

/** A problem with a two-criterion rubric: weight 2 out of 5, weight 1 out of 10. */
async function problemWithRubric({ status = 'open' } = {}) {
  const [p] = await db('open_problems')
    .insert({
      slug: unique('problem'),
      title: `Test problem ${seq}`,
      summary: 'A test problem.',
      details: 'Details of a test problem.',
      pillar_id: pillarId,
      applications_open_at: db.raw("now() - interval '1 day'"),
      applications_close_at: db.raw("now() + interval '30 days'"),
      status,
    })
    .returning('id');
  const [c1] = await db('rubric_criteria').insert({ problem_id: p.id, name: 'Fit', weight: 2, max_score: 5, sort_order: 1 }).returning('id');
  const [c2] = await db('rubric_criteria').insert({ problem_id: p.id, name: 'Feasibility', weight: 1, max_score: 10, sort_order: 2 }).returning('id');
  return { id: p.id, c1: c1.id, c2: c2.id };
}

/** An application as the public form stores it (the form itself is the portal's test). */
async function application(problemId, over = {}, { email } = {}) {
  const [record] = await db('crm_records')
    .insert({ display_name: unique('Test University'), record_kind: 'organization', relationship_type: 'university', country_code: 'US' })
    .returning('id');
  const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Ana Lead', email: email ?? `${unique('lead')}@example.org`, is_primary: true }).returning('id');
  const [a] = await db('applications')
    .insert({
      problem_id: problemId,
      record_id: record.id,
      contact_id: contact.id,
      team_name: unique('Team'),
      university_name: 'Test University',
      program: 'Information Systems',
      team_size: 4,
      proposal_summary: 'We will build it.',
      requested_amount_usd: 1500,
      proposed_start: '2027-01-01',
      proposed_end: '2027-06-01',
      access_token_hash: randomBytes(32).toString('hex'),
      access_token_expires_at: new Date(Date.now() + 86_400_000),
      ...over,
    })
    .returning(['id', 'access_token_hash']);
  return { id: a.id, recordId: record.id, tokenHash: a.access_token_hash };
}

/** Approve through the service (decisions themselves are tested below). */
async function approved(problemId) {
  const app = await application(problemId);
  await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
  return app;
}

/** What the portal does when a team sends a report (services/portal.js submitProgressReport). */
async function sendReport(milestoneId, body = 'Here is our progress.') {
  const existing = await db('progress_reports').where({ milestone_id: milestoneId }).first('id');
  if (existing) await db('progress_reports').where({ id: existing.id }).update({ status: 'submitted', body });
  else await db('progress_reports').insert({ milestone_id: milestoneId, body });
  await db('milestones').where({ id: milestoneId }).update({ status: 'report_submitted' });
  return (await db('progress_reports').where({ milestone_id: milestoneId }).first('id')).id;
}

before(async () => {
  ({ id: pillarId } = await db('pillars').orderBy('id').first('id'));
  // Final polish R23: the Website editor opens only the Website now; the board's reviewers
  // here are admins (board.score is admins'), and websiteEditor checks the refusals.
  [admin, admin2, editor, editor2, viewer, websiteEditor] = await Promise.all([session(['admin']), session(['admin']), session(['admin']), session(['admin']), session(['viewer']), session(['editor'])]);
});

after(async () => {
  setEmailTransportForTests();
  await setSetting('show_example_data', true, null).catch(() => {});
});

// ---------------------------------------------------------------------------------

// Access: the board holds applicants' names, plans and money, so only admins open it.
// The service checks the role too, so a script or job cannot skip the screen's rule.
describe('who may do what (§4)', () => {
  test('a viewer or a Website editor cannot open the board; admins can', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    for (const who of [viewer, websiteEditor]) {
      await page(who, '/admin/board/problems').expect(403);
      await page(who, `/admin/board/problems/${p.id}`).expect(403);
      await page(who, `/admin/board/applications/${app.id}`).expect(403);
    }
    for (const who of [editor, admin]) {
      await page(who, '/admin/board/problems').expect(200);
      // R28: the problem's page lists its applications.
      const problemPage = await page(who, `/admin/board/problems/${p.id}`).expect(200);
      assert.match(problemPage.text, new RegExp(`data-application-id="${app.id}"`));
      await page(who, `/admin/board/applications/${app.id}`).expect(200);
    }
  });

  test('a Website editor cannot decide, change problems, publish or touch milestones (R23)', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    const res = await form(websiteEditor, `/admin/board/applications/${app.id}/decision`, { decision: 'approve' }).expect(403);
    assert.doesNotMatch(res.text, /Application approved/);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'submitted');
    await form(websiteEditor, '/admin/board/problems', { title: 'X', summary: 'X', details: 'X', pillarId, status: 'draft' }).expect(403);
    await form(websiteEditor, `/admin/board/problems/${p.id}/criteria`, { name: 'X', weight: '1', maxScore: '5' }).expect(403);
    await form(websiteEditor, `/admin/board/applications/${app.id}/publish`, { published: '1' }).expect(403);
    await form(websiteEditor, `/admin/board/applications/${app.id}/milestones`, { title: 'X', dueOn: '2027-02-01', amountUsd: '10' }).expect(403);
    // The service refuses too, so a script or job can't skip the rule.
    await assert.rejects(board.decideApplication(app.id, { decision: 'approve' }, { user: websiteEditor.user }), { status: 403 });
    await page(websiteEditor, `/admin/board/applications/${app.id}`).expect(403);
  });

  test('the website editor says where board records shown on the public page are edited (§8.3)', async () => {
    const { describeSource } = await import('../../src/services/approvals-website.js');
    const p = await problemWithRubric();
    const app = await approved(p.id);
    const { milestoneId } = await board.addMilestone(app.id, { title: 'Source check', dueOn: '2030-01-01', amountUsd: '5' }, { user: admin.user });
    assert.equal((await describeSource('open_problem', String(p.id))).href, `/admin/board/problems/${p.id}`);
    assert.equal((await describeSource('application', String(app.id))).href, `/admin/board/applications/${app.id}`);
    const m = await describeSource('milestone', String(milestoneId));
    assert.equal(m.area, 'University board');
    assert.equal(m.href, `/admin/board/applications/${app.id}#milestone-${milestoneId}`);
  });

  test('the area shows the real screens, not the "later phase" placeholder', async () => {
    const res = await page(admin, '/admin/board/problems').expect(200);
    assert.doesNotMatch(res.text, /arrives in a later build phase/);
    assert.match(res.text, /data-admin-area="board" aria-current="page"/);
    assert.doesNotMatch(res.text, /\sstyle="/);
  });
});

// ---------------------------------------------------------------------------------

// A problem cannot open without a scoring criterion, its address (slug) stays fixed
// when the title changes, and a criterion that already holds scores cannot be removed
// or have its maximum lowered below a given score (that would corrupt the averages).
describe('open problems and their scoring guide', () => {
  test('a new problem is a draft; it opens only once it has a criterion; dates are staff-time days', async () => {
    const opens = addDays(await today(), 1);
    const closes = addDays(opens, 20);
    const fields = { title: 'Water tank reminders', summary: 'Short.', details: 'Long.', pillarId: String(pillarId), fundingAvailableUsd: '2,500', opensOn: opens, closesOn: closes };

    const refused = await form(admin, '/admin/board/problems', { ...fields, status: 'open' }).expect(422);
    assert.match(refused.text, /Add at least one scoring criterion before opening/);

    const created = await form(admin, '/admin/board/problems', { ...fields, status: 'draft' }).expect(303);
    const id = Number(/\/admin\/board\/problems\/(\d+)/.exec(created.headers.location)[1]);
    const row = await db('open_problems').where({ id }).first();
    assert.equal(row.status, 'draft');
    assert.equal(row.slug, 'water-tank-reminders');
    assert.equal(Number(row.funding_available_usd), 2500);
    const problem = await board.getProblem(id);
    assert.equal(problem.opensOn, opens, 'the opening day reads back as typed');
    assert.equal(problem.closesOn, closes, 'the closing day reads back as typed');
    assert.ok(row.applications_close_at > row.applications_open_at);
    assert.equal((await auditRows('board.problem_create', id)).length, 1);

    await form(admin, `/admin/board/problems/${id}/criteria`, { name: 'Fit', weight: '2', maxScore: '5' }).expect(303);
    await form(admin, `/admin/board/problems/${id}/criteria`, { name: 'Cost', weight: '0', maxScore: '5' }).expect(422);
    await form(admin, `/admin/board/problems/${id}`, { ...fields, title: 'Water tank reminders, renamed', status: 'open' }).expect(303);
    const opened = await db('open_problems').where({ id }).first();
    assert.equal(opened.status, 'open');
    assert.equal(opened.slug, 'water-tank-reminders', 'the address stays when the title changes');
    assert.equal((await auditRows('board.problem_update', id)).length, 1);

    const closeBeforeOpen = await form(admin, `/admin/board/problems/${id}`, { ...fields, closesOn: addDays(opens, -1), status: 'open' }).expect(422);
    assert.match(closeBeforeOpen.text, /must close on or after the day they open/);
  });

  test('a scored criterion can’t be removed or have its maximum lowered below a given score', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await board.saveReview(app.id, { [`score_${p.c2}`]: '8' }, { user: editor.user });
    await assert.rejects(board.removeCriterion(p.id, p.c2, { user: admin.user }), { status: 409, code: 'criterion_in_use' });
    await assert.rejects(board.updateCriterion(p.id, p.c2, { name: 'Feasibility', weight: '1', maxScore: '5' }, { user: admin.user }), { status: 409, code: 'max_below_scores' });
    const confirm = await page(admin, `/admin/board/problems/${p.id}/criteria/${p.c2}/remove`).expect(200);
    assert.match(confirm.text, /can’t be removed/);
    // An unscored one goes, after its confirmation page.
    await page(admin, `/admin/board/problems/${p.id}/criteria/${p.c1}/remove`).expect(200);
    await form(admin, `/admin/board/problems/${p.id}/criteria/${p.c1}/remove`).expect(303);
    assert.equal(await db('rubric_criteria').where({ id: p.c1 }).first(), undefined);
    assert.equal((await auditRows('board.criterion_remove', p.c1)).length, 1);
  });

  test('criteria move up and down by button', async () => {
    const p = await problemWithRubric({ status: 'draft' });
    await form(admin, `/admin/board/problems/${p.id}/criteria/${p.c2}/move`, { direction: 'up' }).expect(303);
    assert.deepEqual(await db('rubric_criteria').where({ problem_id: p.id }).orderBy('sort_order').pluck('id'), [p.c2, p.c1]);
  });
});

// ---------------------------------------------------------------------------------

// A reviewer with a conflict must not influence the result. It is enforced three times:
// the page hides the form, the service refuses, and a database trigger refuses a score
// written straight into review_scores (the Data screen's path).
describe('conflict of interest blocks scoring (§4 note 2)', () => {
  test('ticking the box blocks the scoring form, the service and the database', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await form(editor, `/admin/board/applications/${app.id}/conflict`, { conflict: '1' }).expect(303);

    const res = await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', [`score_${p.c2}`]: '5', recommendation: 'fund', intent: 'submit' }).expect(403);
    assert.match(res.text, /conflict of interest/);
    const review = await db('application_reviews').where({ application_id: app.id, reviewer_id: editor.id }).first();
    assert.equal(review.conflict_of_interest, true);
    assert.equal(review.submitted_at, null);
    assert.equal((await db('review_scores').where({ review_id: review.id })).length, 0);

    // The page says so instead of offering the form.
    const detail = await page(editor, `/admin/board/applications/${app.id}`).expect(200);
    assert.match(detail.text, /You declared a conflict of interest, so you can’t score this application/);
    assert.doesNotMatch(detail.text, /data-review-form/);

    // The Data screen's path: a score written straight into the table is refused too.
    await assert.rejects(db('review_scores').insert({ review_id: review.id, criterion_id: p.c1, score: 3 }), /conflict of interest/);
    assert.equal((await auditRows('board.review_conflict', app.id)).length, 1);
  });

  test('declaring a conflict after scoring removes the scores, which stop counting', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await board.saveReview(app.id, { [`score_${p.c1}`]: '5', [`score_${p.c2}`]: '10', recommendation: 'fund', submit: true }, { user: editor.user });
    assert.equal((await board.weightedScoresFor([app.id])).get(app.id).pct, 100);

    const out = await board.setConflictOfInterest(app.id, { conflict: '1' }, { user: editor.user });
    assert.deepEqual(out, { changed: true, scoresRemoved: 2 });
    assert.equal((await board.weightedScoresFor([app.id])).get(app.id), undefined, 'no weighted score once the only review is a conflict');
    const audit = await auditRows('board.review_conflict', app.id).first();
    assert.equal(audit.after.scoresRemoved, 2);

    // A mistake can be undone before the decision; scoring is open again.
    await board.setConflictOfInterest(app.id, { conflict: '' }, { user: editor.user });
    await board.saveReview(app.id, { [`score_${p.c1}`]: '1' }, { user: editor.user });
  });

  test('an admin who declared a conflict leaves the decision to another admin', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await board.setConflictOfInterest(app.id, { conflict: '1' }, { user: admin.user });
    await assert.rejects(board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user }), { status: 403, code: 'conflict_of_interest' });
    await board.decideApplication(app.id, { decision: 'approve' }, { user: admin2.user });
  });
});

// ---------------------------------------------------------------------------------

// Each submitted review scores (sum of weight x score/max) / sum of weights; the shown
// score is the average over submitted reviews. Drafts and conflicts never count. The
// worked numbers in the comments below are the expected results.
describe('the weighted score (§9.10)', () => {
  test('appears once a review is submitted; drafts and conflicts never count', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    const shown = async () => /data-weighted-score>([\s\S]*?)<\/p>/.exec((await page(admin, `/admin/board/applications/${app.id}`).expect(200)).text)[1];

    // A draft: saved, but no score yet. The first save moves the application on.
    await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', [`score_${p.c2}`]: '5', intent: 'draft' }).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'under_review');
    assert.match(await shown(), /No review has been submitted yet/);

    // Submitting needs every criterion and a recommendation.
    const refused = await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', intent: 'submit' }).expect(422);
    assert.match(refused.text, /Score this criterion before you submit/);
    assert.match(refused.text, /Choose a recommendation before you submit/);
    await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '6', [`score_${p.c2}`]: '5', recommendation: 'fund', intent: 'submit' }).expect(422);

    // Editor: Fit 4/5 (weight 2), Feasibility 5/10 (weight 1) → (2×0.8 + 1×0.5) ÷ 3 = 70%.
    await form(editor, `/admin/board/applications/${app.id}/review`, { [`score_${p.c1}`]: '4', [`score_${p.c2}`]: '5', recommendation: 'fund_with_changes', intent: 'submit' }).expect(303);
    assert.match(await shown(), /70%[\s\S]*from 1 submitted review/);

    // A second reviewer gives full marks → 100%; the average is 85%.
    await board.saveReview(app.id, { [`score_${p.c1}`]: '5', [`score_${p.c2}`]: '10', recommendation: 'fund', submit: true }, { user: editor2.user });
    assert.match(await shown(), /85%[\s\S]*from 2 submitted reviews/);
    // A third reviewer's draft (all zeros) changes nothing.
    await board.saveReview(app.id, { [`score_${p.c1}`]: '0', [`score_${p.c2}`]: '0' }, { user: admin.user });
    assert.deepEqual((await board.weightedScoresFor([app.id])).get(app.id), { pct: 85, reviewCount: 2 });

    // The problem's list of its applications (R28) reads the same query.
    const rows = await board.listProblemApplications(p.id, { user: admin.user });
    assert.equal(rows.find((r) => r.id === app.id).weightedPct, 85);
    assert.match((await page(admin, `/admin/board/problems/${p.id}`).expect(200)).text, new RegExp(`data-application-id="${app.id}"[\\s\\S]*?data-weighted>Score 85%`));

    // A new weight applies at once: Fit weight 1 → editor (0.8 + 0.5)/2 = 65%, editor2 100% → 82.5%.
    await board.updateCriterion(p.id, p.c1, { name: 'Fit', weight: '1', maxScore: '5' }, { user: admin.user });
    assert.equal((await board.weightedScoresFor([app.id])).get(app.id).pct, 82.5);
    assert.equal((await auditRows('board.review_submit', app.id)).length, 2);
  });
});

// ---------------------------------------------------------------------------------

// A decision happens once. It issues a fresh portal link (the old one stops working),
// emails the team, notes it on the CRM contact (flagged board_only so viewers never
// see it) and is audited. The decision note is read on the private portal page, never
// copied into the email. A missing lead email must not undo a saved decision.
describe('decisions (admin only)', () => {
  test('approve: once, emailed with a fresh portal link, noted on the CRM record, audited', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    const res = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'approve', note: 'Well done.' }).expect(303);
    assert.equal(res.headers.location, `/admin/board/applications/${app.id}#decision`);
    const row = await db('applications').where({ id: app.id }).first();
    assert.equal(row.status, 'approved');
    assert.equal(row.decided_by, admin.id);
    assert.ok(row.decided_at);
    assert.equal(row.decision_note, 'Well done.');
    assert.notEqual(row.access_token_hash, app.tokenHash, 'a new link was issued (only its hash is stored)');

    const mail = await db('email_log').where({ template_key: 'applicant_decision', related_type: 'application', related_id: String(app.id) }).first();
    assert.equal(mail.status, 'logged');
    assert.match(mail.subject, /A decision on your application/);
    const note = await db('crm_notes').where({ record_id: app.recordId, kind: 'system' }).first();
    assert.match(note.body, /approved the application/);
    // Final polish R55: the decision line is kept from people who can't open the board.
    assert.equal(note.board_only, true, 'the decision note is flagged board_only');
    const audit = await auditRows('board.application_approve', app.id).first();
    assert.equal(audit.actor_user_id, admin.id);
    assert.equal(audit.after.status, 'approved');

    // The contact's history links back to the application (Inquiries → Contacts).
    const crmPage = await page(admin, `/admin/inquiries/contacts/${app.recordId}`).expect(200);
    assert.match(crmPage.text, new RegExp(`href="/admin/board/applications/${app.id}"`));

    // Only once; and reviews close with the decision.
    await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline', note: 'Changed my mind.' }).expect(409);
    await assert.rejects(board.saveReview(app.id, { [`score_${p.c1}`]: '3' }, { user: editor.user }), { status: 409, code: 'already_decided' });
  });

  test('the emailed link is the one that now opens the portal; the decision is in the owner’s words', async () => {
    // A stand-in SES client: the token only ever exists inside the email, so read it there.
    // The address is not a reserved example domain, which would only be logged.
    const sent = [];
    setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: 'test-1' }) } });
    try {
      const p = await problemWithRubric();
      const app = await application(p.id, {}, { email: `${unique('lead')}@university-test.edu` });
      const { email } = await board.decideApplication(app.id, { decision: 'decline', note: 'Not this time.' }, { user: admin.user });
      assert.equal(email.status, 'sent');
      const text = sent[0].Content.Simple.Body.Text.Data;
      assert.match(text, /not approved this time/);
      assert.doesNotMatch(text, /Not this time\./, 'the note is read on the private page, not in the inbox');
      const token = /\/get-involved\/universities\/my\/([A-Za-z0-9_-]+)/.exec(text)?.[1];
      assert.ok(token, 'the email carries the portal link');
      assert.deepEqual(await findByToken(token), { state: 'valid', applicationId: app.id });
      assert.equal((await findByToken('x'.repeat(43))).state, 'unknown');
    } finally {
      setEmailTransportForTests();
    }
  });

  test('decline needs a note for the team', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    const res = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline' }).expect(422);
    assert.match(res.text, /Write a short note for the team/);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'submitted');
    await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'decline', note: 'Not this round.' }).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'declined');
    assert.equal((await auditRows('board.application_decline', app.id)).length, 1);
  });

  // FA-5: a lead contact with no address made sendEmail's input check throw after the
  // commit: the decision saved, then a 422 page with no message.
  test('a lead contact with no email: the decision is saved and the flash says the email was not sent', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await db('crm_contacts').where({ record_id: app.recordId }).update({ email: null });
    const res = await form(admin, `/admin/board/applications/${app.id}/decision`, { decision: 'approve' }).expect(303);
    assert.equal(res.headers.location, `/admin/board/applications/${app.id}#decision`);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'approved');
    const next = await page(admin, `/admin/board/applications/${app.id}`).expect(200);
    assert.match(next.text, /Application approved\./);
    assert.match(next.text, /The email to the team was not sent: their lead contact has no email address\./);
    assert.equal((await db('email_log').where({ template_key: 'applicant_decision', related_id: String(app.id) })).length, 0);

    // A milestone falling due (also the daily job's path) moves without throwing.
    const t = await today();
    const { milestoneId } = await board.addMilestone(app.id, { title: 'Due soon', dueOn: addDays(t, 3), amountUsd: '10' }, { user: admin.user });
    assert.equal((await db('milestones').where({ id: milestoneId }).first('status')).status, 'report_due');
    assert.deepEqual(await board.markReportsDue({ milestoneIds: [milestoneId] }), { moved: 0, emailed: 0 }, 'already moved, by the save');
  });

  test('show on the public site: only a funded team, and audited', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await form(admin, `/admin/board/applications/${app.id}/publish`, { published: '1' }).expect(409);
    await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
    await form(admin, `/admin/board/applications/${app.id}/publish`, { published: '1' }).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('is_published')).is_published, true);
    await form(admin, `/admin/board/applications/${app.id}/publish`, {}).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('is_published')).is_published, false);
    assert.equal((await auditRows('board.application_publish', app.id)).length, 1);
    assert.equal((await auditRows('board.application_unpublish', app.id)).length, 1);
  });

  test('an approved team is linked to an existing project, or gets a new one', async () => {
    const p = await problemWithRubric();
    const app = await approved(p.id);
    const [type] = await db('project_types').orderBy('sort_order').limit(1).select('id');
    const [province] = await db('provinces').orderBy('name').limit(1).select('id');
    const res = await form(admin, `/admin/board/applications/${app.id}/new-project`, {
      name: unique('Team project'),
      projectTypeId: String(type.id),
      provinceId: String(province.id),
      areaLabel: 'Auki area, Malaita',
      startDate: '2027-01-01',
      endDate: '',
    }).expect(303);
    assert.equal(res.headers.location, `/admin/board/applications/${app.id}#project`);
    const row = await db('applications').where({ id: app.id }).first('project_id');
    const project = await db('projects').where({ id: row.project_id }).first();
    assert.equal(project.status, 'planned');
    assert.equal(project.is_published, false);
    assert.ok((await db('project_checkin_rules').where({ project_id: project.id })).length > 0, 'it starts with its kind’s check-in plan');
    // Unlink, then link it again from the list.
    await form(admin, `/admin/board/applications/${app.id}/project`, { projectId: '' }).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('project_id')).project_id, null);
    await form(admin, `/admin/board/applications/${app.id}/project`, { projectId: String(project.id) }).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('project_id')).project_id, project.id);
    assert.equal((await auditRows('board.application_link_project', app.id)).length, 3);

    // Final polish D8: only a live project is offered or taken (not a draft, not deleted).
    const other = await approved(p.id);
    assert.ok((await board.projectChoices()).some((c) => c.id === project.id));
    for (const state of [{ is_draft: true }, { is_draft: false, deleted_at: new Date() }]) {
      await db('projects').where({ id: project.id }).update(state);
      assert.ok(!(await board.projectChoices()).some((c) => c.id === project.id), JSON.stringify(state));
      const refused = await form(admin, `/admin/board/applications/${other.id}/project`, { projectId: String(project.id) }).expect(422);
      assert.match(refused.text, /Choose a project from the list/);
      // The team already linked to it keeps its link (decision 7): the form lists that
      // project as chosen, labelled, so saving the form again does not unlink it.
      const notLive = state.deleted_at ? 'deleted' : 'draft';
      assert.equal((await board.projectChoices({ currentId: project.id })).find((c) => c.id === project.id)?.notLive, notLive);
      const html = (await page(admin, `/admin/board/applications/${app.id}`).expect(200)).text;
      assert.match(html, new RegExp(`<option value="${project.id}" selected>[^<]*\\(${notLive === 'deleted' ? 'in Recently deleted' : 'draft'}\\)</option>`));
      assert.match(html, notLive === 'deleted' ? /data-linked-project>Linked to [^<]*, which is in Projects → Recently deleted\./ : /data-linked-project>Linked to <a [^>]*>[^<]*<\/a> \(a draft, not on the website\)\./);
      await form(admin, `/admin/board/applications/${app.id}/project`, { projectId: String(project.id) }).expect(303);
      assert.equal((await db('applications').where({ id: app.id }).first('project_id')).project_id, project.id, 'the link is kept');
      assert.equal((await auditRows('board.application_link_project', app.id)).length, 3, 'nothing changed');
    }
    await db('projects').where({ id: project.id }).update({ is_draft: false, deleted_at: null });
    assert.equal((await db('applications').where({ id: other.id }).first('project_id')).project_id, null);
  });
});

// ---------------------------------------------------------------------------------

// A milestone's life: planned, report_due (14 days before its date, set by the daily
// 07:00 job or at save time if already close), report_submitted, approved, then
// funds_released; or cancelled. Committed and released totals follow it. The job must
// be idempotent: a rerun emails nobody twice.
describe('milestones (§9.10) and the daily job (§12)', () => {
  test('the job is registered daily, in staff time', async () => {
    await loadJobs();
    const job = listJobs().find((j) => j.name === 'milestones.report_due');
    assert.deepEqual(job?.schedule, { every: 'day', at: '07:00', tz: 'staff' });
  });

  test('only an approved application gets milestones', async () => {
    const p = await problemWithRubric();
    const app = await application(p.id);
    await assert.rejects(board.addMilestone(app.id, { title: 'First', dueOn: '2027-03-01', amountUsd: '500' }, { user: admin.user }), { status: 409, code: 'not_approved' });
  });

  test('planned → report_due 14 days ahead, by the job (idempotent) and at save time', async () => {
    const p = await problemWithRubric();
    const app = await approved(p.id);
    const t = await today();
    const later = await form(admin, `/admin/board/applications/${app.id}/milestones`, { title: 'Prototype', dueOn: addDays(t, 30), amountUsd: '1,000' }).expect(303);
    assert.equal(later.headers.location, `/admin/board/applications/${app.id}#milestones`);
    const soon = await board.addMilestone(app.id, { title: 'Interviews', dueOn: addDays(t, 10), amountUsd: '250.50' }, { user: admin.user });
    assert.equal(soon.reportDue, true, 'due within 14 days: asked for its report at once');
    const rows = await db('milestones').where({ application_id: app.id }).orderBy('seq');
    assert.deepEqual(rows.map((m) => [m.seq, m.status]), [[1, 'planned'], [2, 'report_due']]);
    const dueMails = () => db('email_log').where({ template_key: 'milestone_report_due' }).whereIn('related_id', rows.map((m) => String(m.id)));
    assert.equal((await dueMails()).length, 1);

    // The job moves the first once its date comes within 14 days, and only once.
    await db('milestones').where({ id: rows[0].id }).update({ due_date: addDays(t, 14) });
    await loadJobs();
    assert.equal((await runJobNow('milestones.report_due')).ran, true);
    assert.equal((await db('milestones').where({ id: rows[0].id }).first('status')).status, 'report_due');
    await runJobNow('milestones.report_due');
    assert.equal((await dueMails()).length, 2, 'a rerun emails nobody again');
    const audit = await auditRows('board.milestone_report_due', rows[0].id);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor_label, 'system');

    // Moving the date out again puts it back to Planned (no report yet).
    await board.updateMilestone(rows[0].id, { title: 'Prototype', dueOn: addDays(t, 40), amountUsd: '1000' }, { user: admin.user });
    assert.equal((await db('milestones').where({ id: rows[0].id }).first('status')).status, 'planned');
  });

  test('emails in quick succession: the newest one’s link opens the team’s page', async () => {
    // The accepted trade-off of one stored link per application (services/board.js
    // emailTeam): Approve, then a milestone already due within 14 days, sends two emails
    // seconds apart, and only the second one's link still works. What must never break is
    // that the newest email's link does.
    const sent = [];
    setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: `test-${sent.length}` }) } });
    try {
      const p = await problemWithRubric();
      const app = await application(p.id, {}, { email: `${unique('lead')}@university-test.edu` });
      await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
      const { reportDue } = await board.addMilestone(app.id, { title: 'Interviews', dueOn: addDays(await today(), 10), amountUsd: '250' }, { user: admin.user });
      assert.equal(reportDue, true);
      const tokens = sent.map((m) => /\/get-involved\/universities\/my\/([A-Za-z0-9_-]+)/.exec(m.Content.Simple.Body.Text.Data)?.[1]);
      assert.equal(tokens.length, 2, 'the decision, then the report-due notice');
      assert.ok(tokens.every(Boolean), 'each email carries a link');
      assert.deepEqual(await findByToken(tokens[1]), { state: 'valid', applicationId: app.id }, 'the newest link works');
      assert.equal((await findByToken(tokens[0])).state, 'unknown', 'the link it replaced opens the "no longer works" page');
    } finally {
      setEmailTransportForTests();
    }
  });

  test('report_submitted → approved → funds_released; changes requested go back to report_due', async () => {
    const p = await problemWithRubric();
    const app = await approved(p.id);
    const t = await today();
    const { milestoneId: m1 } = await board.addMilestone(app.id, { title: 'First', dueOn: addDays(t, 5), amountUsd: '500' }, { user: admin.user });
    const { milestoneId: m2 } = await board.addMilestone(app.id, { title: 'Second', dueOn: addDays(t, 60), amountUsd: '1000' }, { user: admin.user });

    // Funds can't be released before the milestone is approved.
    await assert.rejects(board.releaseFunds(m1, { releasedOn: t, reference: 'TX-1' }, { user: admin.user }), { status: 409, code: 'not_approved' });

    // The team reports; an admin asks for changes (a comment is required).
    const rid = await sendReport(m1);
    const needsComment = await form(admin, `/admin/board/applications/${app.id}/reports/${rid}/review`, { decision: 'changes' }).expect(422);
    assert.match(needsComment.text, /Say what the team should change/);
    await form(admin, `/admin/board/applications/${app.id}/reports/${rid}/review`, { decision: 'changes', comment: 'Add the interview notes.' }).expect(303);
    assert.equal((await db('progress_reports').where({ id: rid }).first('status')).status, 'changes_requested');
    assert.equal((await db('milestones').where({ id: m1 }).first('status')).status, 'report_due');
    const reviewedMail = await db('email_log').where({ template_key: 'progress_report_reviewed', related_id: String(rid) });
    assert.equal(reviewedMail.length, 1);

    // Details are locked once the team has reported.
    await sendReport(m1, 'Now with the notes.');
    await assert.rejects(board.updateMilestone(m1, { title: 'First!', dueOn: addDays(t, 5), amountUsd: '500' }, { user: admin.user }), { status: 409, code: 'milestone_locked' });

    // Editors can't review reports.
    await form(websiteEditor, `/admin/board/applications/${app.id}/reports/${rid}/review`, { decision: 'accept' }).expect(403);
    // Accept → the milestone is approved.
    await form(admin, `/admin/board/applications/${app.id}/reports/${rid}/review`, { decision: 'accept' }).expect(303);
    const approvedRow = await db('milestones').where({ id: m1 }).first();
    assert.equal(approvedRow.status, 'approved');
    assert.equal(approvedRow.approved_by, admin.id);
    await assert.rejects(board.reviewProgressReport(rid, { decision: 'accept' }, { user: admin.user }), { status: 409, code: 'already_reviewed' });

    // Release: a day (not in the future) and a reference.
    const future = await form(admin, `/admin/board/applications/${app.id}/milestones/${m1}/release`, { releasedOn: addDays(t, 2), reference: 'TX-9' }).expect(422);
    assert.match(future.text, /can’t be in the future/);
    await form(admin, `/admin/board/applications/${app.id}/milestones/${m1}/release`, { releasedOn: t, reference: '' }).expect(422);
    await form(admin, `/admin/board/applications/${app.id}/milestones/${m1}/release`, { releasedOn: t, reference: 'TX-9' }).expect(303);
    const released = await db('milestones').where({ id: m1 }).first();
    assert.equal(released.status, 'funds_released');
    assert.equal(released.release_reference, 'TX-9');
    assert.ok(released.released_at);
    await assert.rejects(board.cancelMilestone(m1, {}, { user: admin.user }), { status: 409, code: 'milestone_final' });

    // Committed vs released (§9.10), then the second milestone is cancelled.
    let detail = await board.getApplication(app.id);
    assert.deepEqual([detail.totals.committed, detail.totals.released], [1500, 500]);
    await assert.rejects(board.completeApplication(app.id, { user: admin.user }), { status: 409, code: 'milestones_open' });
    await page(admin, `/admin/board/applications/${app.id}/milestones/${m2}/cancel`).expect(200);
    await form(admin, `/admin/board/applications/${app.id}/milestones/${m2}/cancel`, { reason: 'Plan changed.' }).expect(303);
    detail = await board.getApplication(app.id);
    assert.deepEqual([detail.totals.committed, detail.totals.released], [500, 500]);
    assert.equal((await auditRows('board.milestone_cancel', m2).first()).reason, 'Plan changed.');
    for (const action of ['board.milestone_create', 'board.milestone_funds_release']) assert.ok((await auditRows(action, m1)).length >= 1, action);
    assert.equal((await auditRows('board.progress_report_accept', rid)).length, 1);
    assert.equal((await auditRows('board.progress_report_changes', rid)).length, 1);

    // Nothing left open: the work can be marked completed.
    await form(admin, `/admin/board/applications/${app.id}/complete`).expect(303);
    assert.equal((await db('applications').where({ id: app.id }).first('status')).status, 'completed');
  });

  test('a milestone can’t be changed through another team’s address', async () => {
    const p = await problemWithRubric();
    const a1 = await approved(p.id);
    const a2 = await approved(p.id);
    const { milestoneId } = await board.addMilestone(a1.id, { title: 'Mine', dueOn: '2030-01-01', amountUsd: '1' }, { user: admin.user });
    await page(admin, `/admin/board/applications/${a2.id}/milestones/${milestoneId}/edit`).expect(404);
    await form(admin, `/admin/board/applications/${a2.id}/milestones/${milestoneId}/cancel`).expect(404);
  });
});

// ---------------------------------------------------------------------------------

// The "waiting for you" count and the per-problem list must agree, and example
// applications drop out when example data is hidden (§2.3). Each test first withdraws
// every open application so the count starts from zero.
describe('the board’s waiting line on Open problems (DECISIONS §62; final polish R28)', () => {
  const problemsPage = async (who) => (await page(who, '/admin/board/problems').expect(200)).text;
  const waitingCount = async (who) => Number(/data-card="applications-to-review"><strong data-waiting-count>(\d+)</.exec(await problemsPage(who))?.[1]);

  // R23 (D4): the board's reviewers are admins now, and an admin's waiting count includes
  // the decision, so a review alone no longer empties it (it did for a Website editor).
  test('an admin’s waiting count holds until the decision; the problem’s list says what waits on whom', async () => {
    await db('applications').whereIn('status', ['submitted', 'under_review']).update({ status: 'withdrawn' });
    const p = await problemWithRubric();
    const app = await application(p.id);
    const row = async (who) => new RegExp(`data-application-id="${app.id}"[\\s\\S]*?</tr>`).exec((await page(who, `/admin/board/problems/${p.id}`).expect(200)).text)[0];
    assert.equal(await waitingCount(editor), 1);
    assert.match(await row(editor), /data-waiting-for-you/);
    assert.match(await row(editor), /Your review: Not started/);

    await board.saveReview(app.id, { [`score_${p.c1}`]: '3', [`score_${p.c2}`]: '3', recommendation: 'decline', submit: true }, { user: editor.user });
    assert.equal(await waitingCount(editor), 1, 'reviewed, still waiting on the decision');
    assert.match(await row(editor), /data-waiting-for-you/);
    assert.match(await row(editor), /Your review: Submitted/);
    assert.equal(await waitingCount(admin), 1, 'still waiting on the admin’s decision');
    assert.match(await row(admin), /Your review: Not started/);
    // A Website editor has no waiting line: the board is refused (D4).
    await page(websiteEditor, '/admin/board/problems').expect(403);

    // A progress report waiting: on the waiting line, on the problem's row and on the
    // application's row of its problem's list (admins only).
    await board.decideApplication(app.id, { decision: 'approve' }, { user: admin.user });
    assert.equal(await waitingCount(admin), 0, 'decided: nothing waits');
    assert.doesNotMatch(await row(admin), /data-waiting-for-you/);
    const { milestoneId } = await board.addMilestone(app.id, { title: 'Report me', dueOn: '2030-01-01', amountUsd: '5' }, { user: admin.user });
    await sendReport(milestoneId);
    const list = await problemsPage(admin);
    assert.match(list, /progress reports? waiting for your review/);
    assert.match(new RegExp(`data-problem-id="${p.id}"[\\s\\S]*?</tr>`).exec(list)[0], /1 progress report to review/);
    assert.match(await row(admin), /data-report-waiting/);
    assert.match(await row(editor), /data-report-waiting/, 'every admin sees it');
  });

  test('example applications drop out of the count when example data is hidden, and the line says so', async () => {
    await db('applications').whereIn('status', ['submitted', 'under_review']).update({ status: 'withdrawn' });
    const p = await problemWithRubric();
    await application(p.id, { is_example: true });
    const line = async () => /data-card="applications-to-review">([\s\S]*?)<\/p>/.exec(await problemsPage(admin))[1];
    assert.match(await line(), /data-waiting-count>1</);
    await setSetting('show_example_data', false, null);
    try {
      const html = await line();
      assert.match(html, /data-waiting-count>0</);
      assert.match(html, /The problems also list 1 example application/);
    } finally {
      await setSetting('show_example_data', true, null);
    }
  });
});
