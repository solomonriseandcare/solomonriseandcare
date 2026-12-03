// Regression tests for the final cross-cutting "robust" hunt (failure paths, double
// submits, races), 2026-12-03. Each describe block pins one confirmed finding:
//   - an admin POST with no form body answers 4xx, never a 500 (src/app.js);
//   - a double-click on Send invite, Send new invite or Change role (for someone still
//     invited) emails one link, and the first link keeps working; several invites for
//     a new address at once answer no 500 (services/users.js createInvite);
//   - MFA set-up turns on once: a second copy of the request never replaces the
//     recovery codes another page shows (services/users.js enableMfa, routes/auth.js);
//   - the same new indicator added several times at once answers no 500, and two new
//     numbers at once get different keys (services/metrics.js lockCreates);
//   - a refused story, business, entry or quarterly report form puts the focus on its
//     error notice (autofocus in projects/_errors.ejs and inquiries/_errors.ejs);
//   - the forms whose repeat does harm are marked data-submit-once and their pages load
//     public/js/site/submit-once.js (what the guard does is a browser behaviour:
//     tests/e2e/sweep-final-robust.desktop.spec.js).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom, freshTotp } from '../helpers/auth.js';

const { agent, db } = await createTestApp({ files: ['seed-demo.sql'] });
const email = await import('../../src/services/email.js');
const users = await import('../../src/services/users.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const metrics = await import('../../src/services/metrics.js');

const FROM = 'SRCA <hello@solomonriseandcare.org>';
// Log mode with a sender: every email gets an email_log row with status 'logged'.
const logMode = () => email.setEmailTransportForTests({ mode: 'log', from: FROM });
logMode();
after(() => email.setEmailTransportForTests());

let seq = 0;
const newAddress = () => `final-robust-${process.pid}-${++seq}@solomonriseandcare.org`;
// The page's text with EJS's escapes undone, and the toast's words on it.
const plain = (html) => html.replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&');
const toastOf = (html) => /class="toast__text">([^<]*)</.exec(plain(html))?.[1] ?? '';

const adminUser = await createUser({ roles: ['admin'] });
const admin = agent();
const { csrfToken } = await signIn(admin, adminUser);

// ---------------------------------------------------------------------------------

describe('an admin POST with no form body answers 4xx, not 500', () => {
  const paths = [];
  before(async () => {
    const project = await db('projects').whereNull('deleted_at').orderBy('id').first('id');
    const story = await db('stories').where({ project_id: project.id }).first('id');
    const entry = await db('field_reports').orderBy('created_at').first('id');
    const message = await db('inquiries').orderBy('id').first('id');
    assert.ok(project && entry && message, 'the demo seed has a project, an entry and a message');
    paths.push(
      `/admin/projects/${project.id}`,
      `/admin/projects/${project.id}/business`,
      `/admin/projects/${project.id}/business/details`,
      `/admin/projects/${project.id}/stories`,
      `/admin/entries/${entry.id}/conflicts/1`,
      `/admin/entries/${entry.id}/photos/1`,
      `/admin/inquiries/messages/${message.id}/reply`,
      `/admin/inquiries/messages/${message.id}/answered`,
      `/admin/inquiries/messages/${message.id}/status`,
      `/admin/inquiries/messages/${message.id}/move`,
    );
    if (story) paths.push(`/admin/projects/${project.id}/stories/${story.id}`);
  });

  test('no body at all (only the X-CSRF-Token header)', async () => {
    for (const path of paths) {
      const res = await admin.post(path).set('X-CSRF-Token', csrfToken);
      assert.ok(res.status < 500, `${path} answered ${res.status}`);
    }
  });

  test('a text/plain body, which no parser reads', async () => {
    for (const path of paths) {
      const res = await admin.post(path).set('X-CSRF-Token', csrfToken).set('Content-Type', 'text/plain').send('name=x');
      assert.ok(res.status < 500, `${path} answered ${res.status}`);
    }
  });
});

// ---------------------------------------------------------------------------------

describe('a repeated invite sends one email and keeps the first link working', () => {
  const invitesOf = (to) => db('invites').where({ email: to }).orderBy('id').select('id', 'expires_at', db.raw('expires_at > now() as open'));
  const emailsTo = (to) => db('email_log').where({ to_email: to, template_key: 'staff_invite' }).select('id', 'status');

  async function postInvite(to, role = 'field') {
    const page = await admin.get('/admin/team').expect(200);
    return admin.post('/admin/team/invite').type('form').send({ _csrf: csrfFrom(page.text), email: to, role });
  }

  test('four invites for a new address at once: no 500, one account, one open link, one email', async () => {
    const to = newAddress();
    const page = await admin.get('/admin/team').expect(200);
    const token = csrfFrom(page.text);
    const answers = await Promise.all([1, 2, 3, 4].map(() => admin.post('/admin/team/invite').type('form').send({ _csrf: token, email: to, role: 'field' })));
    assert.deepEqual(answers.map((r) => r.status), [303, 303, 303, 303]);
    assert.equal((await db('users').where({ email: to })).length, 1);
    const invites = await invitesOf(to);
    assert.equal(invites.length, 1, 'one invite: the later requests found it and changed nothing');
    assert.equal(invites[0].open, true);
    assert.equal((await emailsTo(to)).length, 1);
  });

  test('a second Send invite after the first finished: no second email, the first link still works', async () => {
    const to = newAddress();
    const first = await postInvite(to);
    assert.equal(first.status, 303);
    const second = await postInvite(to);
    assert.equal(second.status, 303);
    const invites = await invitesOf(to);
    assert.equal(invites.length, 1);
    assert.equal(invites[0].open, true, 'the link in the first email was not ended');
    assert.equal((await emailsTo(to)).length, 1);
    const next = await admin.get(second.headers.location.replace(/#.*$/, '')).expect(200);
    assert.equal(toastOf(next.text), `An invite for ${to} was made less than a minute ago, so no second email was sent.`);
  });

  test('a corrected role within the minute still sends a new invite with that role', async () => {
    const to = newAddress();
    assert.equal((await postInvite(to, 'field')).status, 303);
    assert.equal((await postInvite(to, 'editor')).status, 303);
    const invites = await invitesOf(to);
    assert.deepEqual(invites.map((i) => i.open), [false, true]);
    const roles = await db('invite_roles as ir').join('roles as r', 'r.id', 'ir.role_id').where('ir.invite_id', invites[1].id).pluck('r.key');
    assert.deepEqual(roles, ['editor']);
    assert.equal((await emailsTo(to)).length, 2);
  });

  test('two Send new invite (Resend) at once: one new link, one email', async () => {
    const to = newAddress();
    const invited = await users.createInvite({ email: to, roles: ['field'], invitedBy: adminUser.id }, null);
    // Older than the repeat window, as an invite sent yesterday would be.
    await db('invites').where({ id: invited.inviteId }).update({ created_at: db.raw("now() - interval '1 day'") });
    const page = await admin.get(`/admin/team/${invited.userId}/resend`).expect(200);
    const token = csrfFrom(page.text);
    const answers = await Promise.all([1, 2].map(() => admin.post(`/admin/team/${invited.userId}/resend`).type('form').send({ _csrf: token })));
    assert.deepEqual(answers.map((r) => r.status), [303, 303]);
    const invites = await invitesOf(to);
    assert.equal(invites.length, 2, 'the old invite and one new one');
    assert.deepEqual(invites.map((i) => i.open), [false, true]);
    assert.equal((await emailsTo(to)).length, 1);
  });

  test('when the first email was held, a second try within the minute goes out', async () => {
    const to = newAddress();
    email.setEmailTransportForTests({ mode: 'ses', from: '' });
    try {
      assert.equal((await postInvite(to)).status, 303);
    } finally {
      logMode();
    }
    assert.deepEqual((await emailsTo(to)).map((e) => e.status), ['held']);
    assert.equal((await postInvite(to)).status, 303);
    assert.deepEqual((await emailsTo(to)).map((e) => e.status).sort(), ['held', 'logged']);
    assert.deepEqual((await invitesOf(to)).map((i) => i.open), [false, true]);
  });

  test('without skipRepeat (scripts/create-admin.mjs) every call makes a new link', async () => {
    const to = newAddress();
    const a = await users.createInvite({ email: to, roles: ['admin'] }, null);
    const b = await users.createInvite({ email: to, roles: ['admin'], allowExisting: true }, null);
    assert.ok(a.url && b.url && a.url !== b.url);
    assert.equal(b.repeat, undefined);
  });
});

// ---------------------------------------------------------------------------------

describe('MFA set-up turns on once', () => {
  const enrolAudits = (userId) => db('audit_log').where({ action: 'mfa.enrol', entity_type: 'user', entity_id: String(userId) });
  const unusedCodeHashes = (userId) => db('mfa_recovery_codes').where({ user_id: userId }).whereNull('used_at').pluck('code_hash');
  // Stored as SHA-256 of the normalised code (services/users.js hashCode).
  const hashOf = (code) => createHash('sha256').update(users.normalizeRecoveryCode(code)).digest('hex');

  test('two enableMfa at once: one returns the codes, the other null; the stored codes are the ones returned', async () => {
    const person = await createUser({ roles: ['editor'], mfa: false });
    const secretEnc = users.newMfaSecret({ id: person.id, email: person.email });
    const results = await Promise.all([users.enableMfa(person.id, secretEnc, null), users.enableMfa(person.id, secretEnc, null)]);
    const shown = results.filter(Boolean);
    assert.equal(shown.length, 1, 'exactly one set of codes');
    assert.equal(results.filter((r) => r === null).length, 1);
    assert.deepEqual((await unusedCodeHashes(person.id)).sort(), shown[0].map(hashOf).sort());
    assert.equal((await enrolAudits(person.id)).length, 1);
  });

  test('two Turn on sign-in codes posts at once: one enrolment, and any codes shown all work', async () => {
    await resetRateLimits();
    const person = await createUser({ roles: ['editor'], mfa: false });
    const a = agent();
    const login = await a.get('/login').expect(200);
    await a.post('/login').type('form').send({ _csrf: csrfFrom(login.text), email: person.email, password: person.password }).expect(303);
    const setUp = await a.get('/mfa').expect(200);
    const secret = /id="mfa-secret">([^<]+)</.exec(setUp.text)[1].replace(/\s+/g, '');
    const form = { _csrf: csrfFrom(setUp.text), code: await freshTotp(secret) };
    const answers = await Promise.all([1, 2].map(() => a.post('/mfa').type('form').send(form)));
    for (const res of answers) assert.ok(res.status < 500, `answered ${res.status}`);
    assert.equal((await enrolAudits(person.id)).length, 1);
    const stored = new Set(await unusedCodeHashes(person.id));
    for (const res of answers.filter((r) => r.status === 200)) {
      const codes = [...res.text.matchAll(/<li><code>([A-Z0-9-]+)<\/code><\/li>/g)].map((m) => m[1]);
      for (const code of codes) assert.ok(stored.has(hashOf(code)), 'a recovery code on the page works');
    }
  });
});

// ---------------------------------------------------------------------------------

describe('new indicators and numbers made at the same moment', () => {
  test('three identical Add indicator posts at once: no 500, one indicator', async () => {
    const label = `Final robust wells ${process.pid}`;
    const page = await admin.get('/admin/projects/tags').expect(200);
    const token = csrfFrom(page.text);
    const answers = await Promise.all([1, 2, 3].map(() => admin.post('/admin/projects/indicators').type('form').send({ _csrf: token, label, unit: 'wells' })));
    assert.deepEqual(answers.map((r) => r.status), [303, 303, 303]);
    const rows = await db('metric_definitions as md')
      .join('metric_definition_versions as v', 'v.id', 'md.published_version_id')
      .whereRaw('lower(v.label) = lower(?)', [label])
      .select('md.id');
    assert.equal(rows.length, 1);
  });

  test('two createMetric with one label at once: two numbers with different keys, no unique-key error', async () => {
    const label = `Final robust people ${process.pid}`;
    const input = { label, definitionText: 'People who came.', unit: 'people', valueType: 'integer', aggregation: 'sum', period: 'all_time' };
    const out = await Promise.all([metrics.createMetric(input, { user: { id: adminUser.id } }), metrics.createMetric(input, { user: { id: adminUser.id } })]);
    assert.notEqual(out[0].key, out[1].key);
  });
});

// ---------------------------------------------------------------------------------

describe('a refused form puts the focus on its error notice', () => {
  // The notice's opening tag, or ''.
  const noticeOf = (html, marker) => new RegExp(`<div class="notice notice--error[^"]*"[^>]*${marker}[^>]*>`).exec(html)?.[0] ?? '';

  test('story edit with an empty title (projects/_errors.ejs)', async () => {
    const story = await db('stories').orderBy('id').first('id', 'project_id');
    assert.ok(story, 'the demo seed has a story');
    const page = await admin.get(`/admin/projects/${story.project_id}/stories/${story.id}`).expect(200);
    const res = await admin.post(`/admin/projects/${story.project_id}/stories/${story.id}`).type('form').send({ _csrf: csrfFrom(page.text), title: '', body: '' });
    assert.equal(res.status, 422);
    assert.match(noticeOf(res.text, 'id="form-errors"'), /\bautofocus\b/);
  });

  test('business profile with no name (projects/_errors.ejs)', async () => {
    const project = await db('projects').whereNull('deleted_at').orderBy('id').first('id');
    const page = await admin.get(`/admin/projects/${project.id}/business`);
    const res = await admin.post(`/admin/projects/${project.id}/business`).type('form').send({ _csrf: csrfFrom(page.text), name: '', whatItDoes: '' });
    assert.equal(res.status, 422);
    assert.match(noticeOf(res.text, 'id="form-errors"'), /\bautofocus\b/);
  });

  test('a quarterly report for a quarter that does not exist (inquiries/_errors.ejs)', async () => {
    const page = await admin.get('/admin/inquiries/reports').expect(200);
    const res = await admin.post('/admin/inquiries/reports').type('form').send({ _csrf: csrfFrom(page.text), quarter: 'nonsense' });
    assert.equal(res.status, 422);
    assert.match(noticeOf(res.text, 'data-form-errors'), /\bautofocus\b/);
  });
});

// ---------------------------------------------------------------------------------

describe('once-only forms are marked and their pages load the guard', () => {
  const guard = /<script type="module" src="\/js\/site\/submit-once\.js\?v=[^"]+"><\/script>/;
  const onceForms = (html) => [...html.matchAll(/<form\b[^>]*\bdata-submit-once\b[^>]*>/g)].map((m) => /action="([^"]*)"/.exec(m[0])?.[1]);

  test('the sign-in page (bare layout)', async () => {
    const res = await agent().get('/login').expect(200);
    assert.match(res.text, guard);
    assert.deepEqual(onceForms(res.text), ['/login']);
  });

  test('the MFA set-up page', async () => {
    await resetRateLimits();
    const person = await createUser({ roles: ['editor'], mfa: false });
    const a = agent();
    const login = await a.get('/login').expect(200);
    await a.post('/login').type('form').send({ _csrf: csrfFrom(login.text), email: person.email, password: person.password }).expect(303);
    const res = await a.get('/mfa').expect(200);
    assert.match(res.text, /id="mfa-secret"/);
    assert.match(res.text, guard);
    assert.deepEqual(onceForms(res.text), ['/mfa']);
  });

  test('Team: the invite card; a message: the reply form (admin layout)', async () => {
    const team = await admin.get('/admin/team').expect(200);
    assert.match(team.text, guard);
    assert.ok(onceForms(team.text).includes('/admin/team/invite'));
    const message = await db('inquiries as i')
      .where('i.is_spam', false)
      .whereExists(db('crm_contact_emails as e').whereRaw('e.record_id = i.record_id').select(1))
      .orderBy('i.id')
      .first('i.id');
    const page = await admin.get(`/admin/inquiries/messages/${message.id}`).expect(200);
    assert.ok(onceForms(page.text).some((action) => action?.startsWith(`/admin/inquiries/messages/${message.id}/reply`)));
  });
});
