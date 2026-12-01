// The University project board (team request, 2026-12-01): admins post open problems
// in Admin → University board as drafts and publish them; the public board lists the
// open ones until they are closed or their last day passes; teams answer a funded
// problem with an application and an unfunded one with a submission (a link and an
// optional PDF); staff read the answers and move them through their statuses.

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { signRenderTime } = await import('../../src/services/spam.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { staffToday } = await import('../../src/services/checkins.js');

const people = {};
let pillarId;
let seq = 0;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const text = (el) => el?.text.replace(/\s+/g, ' ').trim() ?? null;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Post a problem as the admin; returns its row. */
async function post(over = {}, { publish = true } = {}) {
  seq += 1;
  const res = await form(people.admin, '/admin/board/problems', {
    title: `Water filter challenge ${process.pid}-${seq}`,
    summary: 'Village tanks need a cheap filter.',
    deliverable: 'A tested design for a filter that costs under US$20 to build.',
    pillarId,
    skillsWanted: 'Civil engineering',
    fundingUsd: '',
    closesOn: '',
    ...(publish ? { publish: '1' } : {}),
    ...over,
  });
  assert.equal(res.status, 303, `posted (got ${res.status})`);
  const id = Number(/\/admin\/board\/problems\/(\d+)/.exec(res.headers.location)[1]);
  return db('open_problems').where({ id }).first();
}

/** A visitor with a session and its CSRF token. */
async function visitor() {
  const a = agent();
  const res = await a.get('/login').expect(200);
  return { a, csrf: csrfFrom(res.text) };
}

/** Send a team's answer as a browser would (multipart, token in the address). */
async function answer(problem, fields = {}, { file = null } = {}) {
  await resetRateLimits();
  const v = await visitor();
  seq += 1;
  const all = {
    team_name: `Team ${seq}`,
    university: 'Example State University',
    program: 'Civil Engineering',
    advisor: '',
    name: 'Lead Student',
    email: `team-${process.pid}-${seq}@example.edu`,
    country: 'US',
    state: 'UT',
    proposal: 'We built a sand and charcoal filter and tested it for a month.',
    consent: '1',
    form_ts: signRenderTime(Date.now() - 5000),
    website: '',
    ...fields,
  };
  let req = v.a.post(`/get-involved/universities/problems/${problem.slug}?_csrf=${encodeURIComponent(v.csrf)}`);
  for (const [k, val] of Object.entries(all)) if (val !== undefined) req = req.field(k, val);
  if (file) req = req.attach('file', file.data, { filename: file.name, contentType: file.type });
  const res = await req;
  return { res, v, email: all.email };
}

before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  ({ id: pillarId } = await db('pillars').where({ key: 'basic_needs' }).first('id'));
});

beforeEach(async () => {
  await resetRateLimits();
});

describe('Admin → University board', () => {
  test('only admins post problems; editors look and viewers can’t open it', async () => {
    assert.equal((await page(people.admin, '/admin/board')).status, 200);
    assert.equal((await page(people.editor, '/admin/board')).status, 200);
    assert.equal((await page(people.viewer, '/admin/board')).status, 403);
    assert.equal((await page(people.editor, '/admin/board/problems/new')).status, 403);
    const refused = await form(people.editor, '/admin/board/problems', { title: 'x', summary: 'x', deliverable: 'x', pillarId });
    assert.equal(refused.status, 403);
  });

  test('a problem is saved as a draft with its own address, and a missing field is named', async () => {
    const draft = await post({}, { publish: false });
    assert.equal(draft.status, 'draft');
    assert.match(draft.slug, /^water-filter-challenge-/);
    assert.equal(draft.deliverable, 'A tested design for a filter that costs under US$20 to build.');

    const bad = await form(people.admin, '/admin/board/problems', { title: '', summary: 'x', deliverable: '', pillarId, fundingUsd: 'lots', closesOn: '31/03/2027' });
    assert.equal(bad.status, 422);
    const doc = parse(bad.text);
    assert.ok(doc.querySelector('#problem-title-error'));
    assert.ok(doc.querySelector('#problem-deliverable-error'));
    assert.ok(doc.querySelector('#problem-funding-error'));
    assert.match(text(doc.querySelector('#problem-closes-error')), /2027-03-31/);
  });

  test('publish, close and take back: the board shows a problem only while it is open', async () => {
    const p = await post({}, { publish: false });
    const onBoard = async () => parse((await request.get('/get-involved/universities').expect(200)).text).querySelector(`[data-cms-source="open_problem:${p.id}"]`);
    assert.equal(await onBoard(), null, 'a draft is not on the board');
    await request.get(`/get-involved/universities/problems/${p.slug}`).expect(404);

    const state = (action) => form(people.admin, `/admin/board/problems/${p.id}/state`, { action });
    assert.equal((await state('publish')).status, 303);
    const row = await db('open_problems').where({ id: p.id }).first();
    assert.equal(row.status, 'open');
    assert.equal(row.published_by, people.admin.id);
    assert.ok(await onBoard(), 'published: on the board');

    assert.equal((await state('close')).status, 303);
    assert.equal(await onBoard(), null, 'closed: off the board');
    assert.equal((await state('unpublish')).status, 303);
    assert.equal((await db('open_problems').where({ id: p.id }).first()).status, 'draft');
  });

  test('a problem leaves the board after its last day, and can’t be published past it', async () => {
    const today = await staffToday();
    const lastDay = await post({ closesOn: today });
    const card = (doc, id) => doc.querySelector(`[data-cms-source="open_problem:${id}"]`);
    assert.ok(card(parse((await request.get('/get-involved/universities')).text), lastDay.id), 'open on its last day');

    const past = await post({ closesOn: addDays(today, 10) });
    await db('open_problems').where({ id: past.id }).update({ closes_on: addDays(today, -1) });
    assert.equal(card(parse((await request.get('/get-involved/universities')).text), past.id), null, 'gone the day after');
    await request.get(`/get-involved/universities/problems/${past.slug}`).expect(404);

    await form(people.admin, `/admin/board/problems/${past.id}/state`, { action: 'close' });
    const again = await form(people.admin, `/admin/board/problems/${past.id}/state`, { action: 'publish' });
    assert.equal(again.status, 303);
    assert.equal((await db('open_problems').where({ id: past.id }).first()).status, 'closed', 'still closed');
  });
});

describe('The public board and each problem’s page', () => {
  test('a funded problem takes an application, an unfunded one a submission', async () => {
    const funded = await post({ fundingUsd: '5,000', title: 'Funded filter' });
    const unfunded = await post({ title: 'Unfunded filter' });
    const board = parse((await request.get('/get-involved/universities').expect(200)).text);
    const card = (id) => board.querySelector(`[data-cms-source="open_problem:${id}"]`);
    assert.equal(text(card(funded.id).querySelector('.button')), 'Apply for funding');
    assert.match(text(card(funded.id)), /Funding available: US\$5,000/);
    assert.equal(text(card(unfunded.id).querySelector('.button')), 'Submit a project');
    assert.equal(card(unfunded.id).querySelector('.button').getAttribute('href'), `/get-involved/universities/problems/${unfunded.slug}`);

    const apply = parse((await request.get(`/get-involved/universities/problems/${funded.slug}`).expect(200)).text);
    assert.equal(text(apply.querySelector('h1')), funded.title);
    for (const name of ['team_size', 'amount', 'start', 'end']) assert.ok(apply.querySelector(`[name="${name}"]`), `application asks for ${name}`);
    assert.equal(apply.querySelector('[name="file"]'), null);
    assert.match(apply.querySelector('form').getAttribute('action'), /\?_csrf=/);

    const submit = parse((await request.get(`/get-involved/universities/problems/${unfunded.slug}`).expect(200)).text);
    for (const name of ['work_link', 'file']) assert.ok(submit.querySelector(`[name="${name}"]`), `submission asks for ${name}`);
    assert.equal(submit.querySelector('[name="amount"]'), null);
  });

  test('a submission with a link and a PDF is stored privately, in the CRM too', async () => {
    const p = await post({ title: 'Submission target' });
    const { res, email } = await answer(p, { work_link: 'https://drive.example.org/our-filter' }, { file: { data: PDF, name: 'report.pdf', type: 'application/pdf' } });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `/get-involved/universities/problems/${p.slug}`);

    const row = await db('applications').where({ problem_id: p.id }).first();
    assert.equal(row.kind, 'submission');
    assert.equal(row.work_link, 'https://drive.example.org/our-filter');
    assert.equal(row.requested_amount_usd, null);
    const contact = await db('crm_contacts').where({ id: row.contact_id }).first();
    assert.equal(contact.email, email);
    const record = await db('crm_records').where({ id: row.record_id }).first();
    assert.deepEqual([record.display_name, record.relationship_type], ['Example State University', 'university']);

    const [file] = await db('application_files as af').join('media as m', 'm.id', 'af.media_id').where('af.application_id', row.id).select('m.*');
    assert.deepEqual([file.kind, file.review_status], ['document', 'pending']);
    await request.get(`/media/${file.id}`).expect(404);
    assert.equal((await page(people.editor, `/media/${file.id}`)).status, 200, 'staff can open it');
  });

  test('an application needs a team size, an amount and dates in order', async () => {
    const p = await post({ title: 'Application target', fundingUsd: '2500' });
    const { res } = await answer(p, { team_size: '0', amount: 'a lot', start: '2027-05-01', end: '2027-04-01' });
    assert.equal(res.status, 303);
    assert.match(res.headers.location, /#team-form-errors$/);
    assert.equal(await db('applications').where({ problem_id: p.id }).first(), undefined);

    const ok = await answer(p, { team_size: '4', amount: '$2,000', start: '2027-02-01', end: '2027-05-31' });
    assert.equal(ok.res.status, 303);
    const row = await db('applications').where({ problem_id: p.id }).first();
    assert.equal(row.kind, 'application');
    assert.equal(Number(row.requested_amount_usd), 2000);
    assert.equal(row.team_size, 4);
  });

  test('the answers that need fixing come back with a message under each field', async () => {
    const p = await post({ title: 'Fix me' });
    const { res, v } = await answer(p, { team_name: '', email: 'not-an-email', work_link: 'ftp://nope' }, { file: { data: Buffer.from('not a pdf'), name: 'x.pdf', type: 'application/pdf' } });
    assert.match(res.headers.location, /#team-form-errors$/);
    const doc = parse((await v.a.get(`/get-involved/universities/problems/${p.slug}`).expect(200)).text);
    for (const name of ['team_name', 'email', 'work_link', 'file']) assert.ok(doc.querySelector(`#team-${name}-error`), `${name} has a message`);
    assert.equal(doc.querySelector('#team-university').getAttribute('value'), 'Example State University', 'answers are kept');
    assert.equal(await db('applications').where({ problem_id: p.id }).first(), undefined);
  });

  test('spam (the hidden box filled in) is thanked and dropped', async () => {
    const p = await post({ title: 'Spam target' });
    const { res } = await answer(p, { website: 'https://spam.example' });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `/get-involved/universities/problems/${p.slug}`);
    assert.equal(await db('applications').where({ problem_id: p.id }).first(), undefined);
  });
});

describe('Reading the answers', () => {
  test('staff read an answer and move it along; a problem with answers can’t be deleted', async () => {
    const p = await post({ title: 'Answered problem' });
    await answer(p);
    const row = await db('applications').where({ problem_id: p.id }).first();

    const list = parse((await page(people.editor, `/admin/board/problems/${p.id}`).expect(200)).text);
    assert.ok(list.querySelector(`a[href="/admin/board/responses/${row.id}"]`));
    const one = parse((await page(people.editor, `/admin/board/responses/${row.id}`).expect(200)).text);
    assert.match(text(one.querySelector('main') ?? one), /We built a sand and charcoal filter/);

    assert.equal((await form(people.editor, `/admin/board/responses/${row.id}`, { status: 'approved', note: 'Strong work.' })).status, 303);
    const decided = await db('applications').where({ id: row.id }).first();
    assert.deepEqual([decided.status, decided.decided_by, decided.decision_note], ['approved', people.editor.id, 'Strong work.']);

    const del = await form(people.admin, `/admin/board/problems/${p.id}/delete`, {});
    assert.equal(del.status, 303);
    assert.ok(await db('open_problems').where({ id: p.id }).first(), 'kept');

    const empty = await post({ title: 'Nobody answered' }, { publish: false });
    assert.equal((await form(people.admin, `/admin/board/problems/${empty.id}/delete`, {})).status, 303);
    assert.equal(await db('open_problems').where({ id: empty.id }).first(), undefined);
  });
});
