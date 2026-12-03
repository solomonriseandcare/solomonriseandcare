// Sidebar count badges (brief §2.1; MASTER_PLAN §3.7, admin-shell.md §15.2): who sees
// which badge, that each counts what its area's list counts, that example rows drop out
// when example data is hidden, that a page asks for them in one statement (and error
// pages, JSON and viewers not at all), and that a failing count never breaks a page.
// Final polish (R34): the University board's applications count is gone (R28);
// archived messages, and entries of drafts and projects in Recently deleted, are not
// waiting (D2, D8).

// What a badge is: the small number beside Inquiries, Projects and Team in the sidebar,
// saying how much is waiting for someone. src/services/badges.js builds all four counts
// in one SQL statement (tagged with the comment admin-badges, which the cost tests
// look for) and only for people who can act on them.
//
// Set-up: one database with seed-demo.sql; four sessions from signedInCookie().
// listCounts() below rewrites each area's own rule independently, so if badges.js and
// an area's list ever disagree, the test shows the difference.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { badgeCounts, BADGE_SOURCES } = await import('../../src/services/badges.js');
const { WAITING_SQL } = await import('../../src/services/reports.js');
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');

const people = {};
const page = (who, url) => request.get(url).set('Cookie', people[who].cookie);

before(async () => {
  for (const [who, roles] of [['admin', ['admin']], ['editor', ['editor']], ['viewer', ['viewer']], ['field', ['field']]]) {
    const { id, cookie } = await signedInCookie(roles, { displayName: `Badge ${who}` });
    people[who] = { id, cookie, user: { id, roles } };
  }
});

// Switch the show_example_data setting and clear the cache so the next query sees it.
const showExamples = async (on) => {
  await setSetting('show_example_data', on, null);
  clearSettingsCache();
};
/** The counts each area's own list uses, written independently of badges.js. */
async function listCounts() {
  const ex = (alias) => `(srca_show_example_data() or not ${alias}.is_example)`;
  const n = async (q) => Number((await q.count({ n: '*' }).first()).n);
  const out = {
    inquiries: await n(db('inquiries as i').where({ 'i.is_spam': false }).whereNull('i.archived_at').whereNull('i.first_staff_response_at').whereRaw(ex('i'))),
    entries: await n(db('field_reports as fr').join('projects as p', 'p.id', 'fr.project_id').whereRaw(`${WAITING_SQL} and fr.entry_type <> 'story'`).whereRaw(ex('fr')).where({ 'p.is_draft': false }).whereNull('p.deleted_at')),
    stories: await n(
      db('field_reports as fr')
        .join('projects as p', 'p.id', 'fr.project_id')
        .where({ 'fr.entry_type': 'story', 'fr.status': 'pending_review', 'p.is_draft': false })
        .whereNull('p.deleted_at')
        .whereNotExists(db('stories as s').whereRaw('s.report_id = fr.id'))
        .whereRaw(ex('fr')),
    ),
    help: await n(db('field_help_messages as h').where({ 'h.status': 'new' }).whereRaw(ex('h'))),
  };
  return out;
}

async function anInquiry({ spam = false, answered = false, example = false } = {}) {
  const base = await db('inquiries').first('record_id', 'contact_id', 'inquiry_type_id', 'country_code');
  const [row] = await db('inquiries')
    .insert({
      ...base,
      message: 'Badge test',
      consent_to_contact: true,
      source_page: '/contact',
      is_spam: spam,
      spam_reason: spam ? 'test' : null,
      first_staff_response_at: answered ? db.fn.now() : null,
      is_example: example,
    })
    .returning('id');
  return row.id;
}

/** A real project that is a draft, or in Recently deleted (final polish D8). */
async function aProject({ draft = false, deleted = false } = {}) {
  const base = await db('projects').first('project_type_id', 'focus_area_id', 'province_id');
  const [p] = await db('projects')
    .insert({
      ...base,
      slug: `badge-${randomUUID().slice(0, 8)}`,
      name: 'Badge test project',
      area_label: 'Honiara',
      status: 'active',
      start_date: '2026-01-01',
      is_published: false,
      is_draft: draft,
      deleted_at: deleted ? db.fn.now() : null,
    })
    .returning('id');
  return p.id;
}

async function anEntry({ status = 'pending_review', type = 'visit', example = false, projectId = null } = {}) {
  const base = await db('field_reports').first('project_id', 'submitted_by');
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId ?? base.project_id,
    submitted_by: base.submitted_by,
    entry_type: type,
    device_created_at: db.fn.now(),
    visit_date: db.raw('current_date'),
    note: type === 'story' ? 'A story' : null,
    gps_status: 'skipped',
    status,
    review_comment: status === 'needs_changes' ? 'Please check the number' : null,
    reviewed_by: status === 'pending_review' ? null : people.admin.id,
    reviewed_at: status === 'pending_review' ? null : db.fn.now(),
    client_app_version: 'test',
    is_example: example,
  });
  return id;
}

async function aHelpMessage({ status = 'new', example = false } = {}) {
  const id = randomUUID();
  await db('field_help_messages').insert({
    id,
    user_id: people.field.id,
    message: 'I forgot my password',
    status,
    answered_by: status === 'answered' ? people.admin.id : null,
    answered_at: status === 'answered' ? db.fn.now() : null,
    device_created_at: db.fn.now(),
    client_app_version: 'test',
    is_example: example,
  });
  return id;
}

// A badge is a call to act, so a role that cannot act on a list gets no count for it
// (null, not 0) and pays nothing for the query.
describe('who sees which badge (only people who can act on it)', () => {
  test('admins see all four; a Website editor (R23) and viewers none; no applications count (R34)', async () => {
    const admin = await badgeCounts(people.admin.user);
    const editor = await badgeCounts(people.editor.user);
    const viewer = await badgeCounts(people.viewer.user);
    for (const k of ['inquiries', 'entries', 'stories', 'help']) assert.equal(typeof admin[k], 'number', k);
    assert.deepEqual(editor, { inquiries: null, entries: null, stories: null, help: null }, 'the Website editor acts on none of them');
    assert.deepEqual(viewer, { inquiries: null, entries: null, stories: null, help: null });
    assert.ok(!('applications' in admin), 'the board badge count is gone with its Applications page');
    assert.ok(!('applications' in BADGE_SOURCES));
  });

  test('each badge counts what its area’s list counts', async () => {
    await anInquiry();
    await anEntry();
    await anEntry({ type: 'story' });
    await aHelpMessage();
    assert.deepEqual(await badgeCounts(people.admin.user), await listCounts());
  });
});

// With example data hidden (as in production), only real rows count; spam, answered,
// sent-back and decided rows never do; archived messages and entries of drafts or
// Recently deleted projects are not waiting. Each kind of excluded row is added here
// and the counts must move by exactly one per kind that should count.
describe('what counts', () => {
  before(() => showExamples(false));
  after(() => showExamples(true));

  test('with example data hidden, only real rows count; spam, answered, sent-back and decided rows never do', async () => {
    const start = await badgeCounts(people.admin.user);
    assert.deepEqual(start, await listCounts(), 'the same rule as the lists with examples hidden');

    await anInquiry();
    await anInquiry({ spam: true });
    await anInquiry({ answered: true });
    await anInquiry({ example: true });
    await anEntry();
    await anEntry({ status: 'needs_changes' });
    await anEntry({ status: 'approved' });
    await anEntry({ example: true });
    await anEntry({ type: 'story' });
    await aHelpMessage();
    await aHelpMessage({ status: 'answered' });
    await aHelpMessage({ example: true });

    // Final polish: an archived message waits on nobody (D2); an entry or story of a
    // draft or a project in Recently deleted is not waiting (D8).
    const archived = await anInquiry();
    await db('inquiries').where({ id: archived }).update({ archived_at: db.fn.now() });
    const gone = await aProject({ deleted: true });
    const draft = await aProject({ draft: true });
    await anEntry({ projectId: gone });
    await anEntry({ projectId: draft });
    await anEntry({ projectId: gone, type: 'story' });

    const now = await badgeCounts(people.admin.user);
    assert.deepEqual(now, await listCounts(), 'still the lists’ own rule');
    assert.equal(now.inquiries - start.inquiries, 1, 'one waiting inquiry');
    assert.equal(now.entries - start.entries, 1, 'one waiting entry (stories are counted apart)');
    assert.equal(now.stories - start.stories, 1, 'one field story waiting for consent');
    assert.equal(now.help - start.help, 1, 'one unanswered help message');
  });
});

// The per-project Waiting column must add up to the badge, including a real entry on
// an example project (it counts, because the entry itself is real).
describe('All projects’ Waiting column (LC-2)', () => {
  before(() => showExamples(false));
  after(() => showExamples(true));

  test('with example data hidden, a real entry on an example project counts there as in the badge', async () => {
    const base = await db('field_reports').first('project_id');
    assert.equal((await db('projects').where({ id: base.project_id }).first('is_example')).is_example, true, 'the demo project is an example');
    await anEntry();
    await anEntry({ type: 'story' });
    const { waitingByProject } = await import('../../src/services/projects.js');
    const byProject = await waitingByProject();
    const sum = (k) => [...byProject.values()].reduce((a, w) => a + w[k], 0);
    const badge = await badgeCounts(people.admin.user);
    assert.ok(badge.entries > 0);
    assert.equal(sum('entries'), badge.entries);
    assert.equal(sum('stories'), badge.stories);
  });
});

// How the numbers are drawn: a visible number hidden from screen readers plus words
// for them ("3 to review, 1 story to confirm"), and a dot on the phone Menu button.
describe('in the sidebar', () => {
  test('Projects shows entries + stories, with the words for screen readers; Team only for admins; viewers see none', async () => {
    const c = await badgeCounts(people.admin.user);
    const res = await page('admin', '/admin').expect(200);
    const projects = /data-admin-area="projects"[^>]*>[\s\S]*?<\/a>/.exec(res.text)[0];
    const total = c.entries + c.stories;
    if (total > 0) {
      assert.match(projects, new RegExp(`<span class="side-badge" aria-hidden="true">${total > 99 ? '99\\+' : total}</span>`));
      const words = [c.entries && `${c.entries} to review`, c.stories && `${c.stories} ${c.stories === 1 ? 'story' : 'stories'} to confirm`].filter(Boolean).join(', ');
      assert.match(projects, new RegExp(`<span class="visually-hidden">, ${words}</span>`));
    }
    const inquiries = /data-admin-area="inquiries"[^>]*>[\s\S]*?<\/a>/.exec(res.text)[0];
    if (c.inquiries) assert.match(inquiries, new RegExp(`<span class="visually-hidden">, ${c.inquiries} new</span>`));
    const team = /data-admin-area="team"[^>]*>[\s\S]*?<\/a>/.exec(res.text)[0];
    if (c.help) assert.match(team, /class="side-badge"/);
    assert.match(res.text, /<span class="admin-bar__dot" aria-hidden="true"><\/span>/, 'the phone Menu shows a dot');

    // A Website editor's sidebar: every other area locked, no badge (R23).
    const editor = await page('editor', '/admin/website').expect(200);
    assert.doesNotMatch(editor.text, /data-admin-area="team"/);
    assert.doesNotMatch(editor.text, /class="side-badge"/);
    const viewer = await page('viewer', '/admin').expect(200);
    assert.doesNotMatch(viewer.text, /class="side-badge"/);
    assert.doesNotMatch(viewer.text, /admin-bar__dot/);
  });

  test('the University board shows no count, even with an application waiting (R34)', async () => {
    assert.ok(Number((await db('applications').where({ status: 'submitted' }).count({ n: '*' }).first()).n) > 0, 'the demo seed has a submitted application');
    const res = await page('admin', '/admin').expect(200);
    const board = /data-admin-area="board"[^>]*>[\s\S]*?<\/a>/.exec(res.text)[0];
    assert.doesNotMatch(board, /side-badge/);
  });
});

// Badges are on every admin page, so their cost matters: exactly one statement per
// GET page, none on error pages, JSON, POSTs or for viewers. A count that fails (here a
// broken SQL fragment swapped in) must leave the page working, just without badges.
describe('cost', () => {
  const counting = () => {
    const seen = [];
    const listener = (q) => {
      if (/\/\* admin-badges \*\//.test(q.sql)) seen.push(q.sql);
    };
    db.on('query', listener);
    return { seen, stop: () => db.off('query', listener) };
  };

  test('one statement per admin page; none on error pages, JSON or for viewers', async () => {
    let c = counting();
    await page('admin', '/admin').expect(200);
    c.stop();
    assert.equal(c.seen.length, 1, 'the sidebar, the Menu dot and the Dashboard share one statement');

    c = counting();
    await page('admin', '/admin/no-such-screen').expect(404);
    c.stop();
    assert.equal(c.seen.length, 0, 'not on a 404');

    c = counting();
    await page('viewer', '/admin').expect(200);
    c.stop();
    assert.equal(c.seen.length, 0, 'viewers see no badges, so nothing is counted');

    c = counting();
    await request.get('/api/auth/session').set('Cookie', people.admin.cookie).expect(200);
    c.stop();
    assert.equal(c.seen.length, 0, 'not on JSON');

    // A form posted back with its errors is drawn in the admin layout too, but badges
    // are for GET pages only (MASTER_PLAN §3.3).
    const { csrfToken } = (await request.get('/api/auth/session').set('Cookie', people.admin.cookie).expect(200)).body;
    c = counting();
    const posted = await request.post('/admin/team/invite').set('Cookie', people.admin.cookie).type('form').send({ _csrf: csrfToken, email: 'not-an-email' });
    c.stop();
    assert.ok(posted.status < 500, `the invite form answered ${posted.status}`);
    assert.match(posted.text, /data-admin-shell/, 'the form came back in the admin layout');
    assert.equal(c.seen.length, 0, 'not on a POST');
  });

  test('a failing count leaves the page working, without badges', async () => {
    const original = BADGE_SOURCES.inquiries.sql;
    BADGE_SOURCES.inquiries.sql = () => '(select count(*) from no_such_table_for_badges)';
    try {
      const res = await page('admin', '/admin').expect(200);
      assert.doesNotMatch(res.text, /class="side-badge"/);
      assert.match(res.text, /<h1 class="page-header__title">Dashboard<\/h1>/);
    } finally {
      BADGE_SOURCES.inquiries.sql = original;
    }
  });
});
