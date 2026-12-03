// News consent and unsubscribe requests in the contact panel (final polish R15, R16;
// src/routes/admin/inquiries-email-prefs.js, _contact-email-prefs.ejs): "Gets news"
// as ticked on a form (the backfill) or as a spoken yes recorded by staff, Record a
// spoken yes (refused while the address asked to stop, unless staff confirm they asked
// again), Stop news, Record an unsubscribe request (an `all` stop from an "unsubscribe"
// reply, source mailto, which the next news send respects), and Stop on a follow.
//
// How it sets up: createTestApp({ files: ['seed-demo.sql'] }) builds this file's own
// database with the example build. before() makes a real (non-example) project with the
// shared email-mail fixtures, and signs in an admin and a viewer through the real
// sign-in and MFA pages (signIn()), so their sessions and CSRF tokens are real. Each
// test makes its own contact with makePerson(), so no test sees another's stops.
// Why it matters: news emails need consent, and a request to stop must always win. A
// stop recorded here is what every later send checks (email_suppressions), so a
// mistake would email someone who asked SRCA not to.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';
import { makePerson, makeRealProject, follow } from './email-mail-fixtures.js';

const { agent, db } = await createTestApp({ files: ['seed-demo.sql'] });
const links = await import('../../src/services/email-links.js');
const email = await import('../../src/services/email.js');
const { suppress } = await import('../../src/services/email-suppress.js');

let admin;
let staff;
let csrf;
let viewerAgent;
let viewerCsrf;
let project;

before(async () => {
  project = await makeRealProject(db);
  admin = await createUser({ roles: ['admin'], displayName: 'Mere Staff' });
  staff = agent();
  ({ csrfToken: csrf } = await signIn(staff, admin));
  const viewer = await createUser({ roles: ['viewer'] });
  viewerAgent = agent();
  ({ csrfToken: viewerCsrf } = await signIn(viewerAgent, viewer));
});

// Shortcuts: the contact's email-choices panel, a POST to its news actions (as staff by
// default), the stops stored for an address (by its hash, the table never holds the
// address itself), and the flash message shown after an action.
const prefsPage = async (recordId) => (await staff.get(`/admin/inquiries/contacts/${recordId}/email-prefs`).expect(200)).text;
const post = (recordId, form, who = staff, token = csrf) => who.post(`/admin/inquiries/contacts/${recordId}/news`).type('form').send({ _csrf: token, back: 'page', ...form });
const stopsOf = async (address) => (await db('email_suppressions').where({ email_hash: links.emailHash(address) }).orderBy('id').select('category', 'source')).map((r) => `${r.category}/${r.source}`);
// Whether a news email to this address would go out now: sends one in log mode and
// returns its status ('suppressed' when a stop applies).
const newsStatus = async (address) => {
  email.setEmailTransportForTests({ mode: 'log' });
  const r = await email.sendEmail({ to: address, templateKey: 'quarterly_report', data: { name: 'x', subject: 's', report: 'r', website_link: 'https://solomonriseandcare.org' } });
  email.setEmailTransportForTests();
  return r.status;
};
const flashOf = async (recordId) => {
  const html = await prefsPage(recordId);
  const m = /class="toast toast--(\w+)" data-toast data-flash>\s*<p class="toast__text">([^<]*)</.exec(html);
  return m ? [m[1], m[2]] : null;
};

// What the contact panel shows about news consent and stops.
describe('what the panel shows', () => {
  test('an existing opt-in reads “Yes (ticked the box on …)” (the backfill); none reads “No”', async () => {
    const yes = await makePerson(db, { optIn: true });
    assert.match(await prefsPage(yes.recordId), /Gets news<\/dt><dd>\s*Yes \(ticked the box on [^)]+\)/);
    const no = await makePerson(db);
    assert.match(await prefsPage(no.recordId), /Gets news<\/dt><dd>\s*No\s*<\/dd>/);
  });

  test('a stop wins over a later ticked box: “No (they asked to stop)”, and a spoken yes with “They asked for news again” lifts it', async () => {
    // They stopped news, then ticked the news box on a form (the form sets the opt-in again).
    const p = await makePerson(db, { optIn: true });
    await suppress(db, { emailHash: links.emailHash(p.email), category: 'news', source: 'link' });
    const html = await prefsPage(p.recordId);
    assert.match(html, /Gets news<\/dt><dd>\s*No \(they asked to stop\)\s*<\/dd>/);
    assert.match(html, /Record a spoken yes/);
    assert.match(html, /They asked for news again/);
    assert.equal(await newsStatus(p.email), 'suppressed', 'and indeed no news goes');
    await post(p.recordId, { person: p.contactId, action: 'spoken_yes', askedAgain: '1' }).expect(303);
    assert.deepEqual(await stopsOf(p.email), []);
    assert.match(await prefsPage(p.recordId), /Yes \(spoken yes recorded by Mere Staff on [^)]+\)/);
    assert.equal(await newsStatus(p.email), 'logged');
  });

  test('the Contacts panel links to the email choices', async () => {
    const p = await makePerson(db);
    const panel = await staff.get(`/admin/inquiries/contacts/${p.recordId}`).expect(200);
    assert.match(panel.text, new RegExp(`id="email-prefs"`));
    assert.match(panel.text, new RegExp(`/admin/inquiries/contacts/${p.recordId}/email-prefs|Record a spoken yes`));
  });
});

// A spoken yes recorded by staff, with who and when. It can't override an earlier stop
// unless staff confirm the person asked for news again.
describe('Record a spoken yes', () => {
  test('sets the opt-in with source staff, who and when, and is audited without an address', async () => {
    const p = await makePerson(db);
    await post(p.recordId, { person: p.contactId, action: 'spoken_yes' }).expect(303);
    const row = await db('crm_contacts').where({ id: p.contactId }).first();
    assert.equal(row.newsletter_opt_in, true);
    assert.equal(row.newsletter_opt_in_source, 'staff');
    assert.equal(Number(row.newsletter_opt_in_by), admin.id);
    assert.ok(row.newsletter_opt_in_at);
    assert.match(await prefsPage(p.recordId), /Yes \(spoken yes recorded by Mere Staff on [^)]+\)/);
    const audit = await db('audit_log').where({ action: 'crm.news_consent', entity_id: String(p.contactId) }).first();
    assert.equal(audit.after.change, 'spoken_yes');
    assert.ok(!JSON.stringify(audit).includes(p.email));
    assert.equal(await newsStatus(p.email), 'logged');
  });

  test('is refused while the address asked to stop news, until staff confirm they asked again', async () => {
    const p = await makePerson(db);
    await suppress(db, { emailHash: links.emailHash(p.email), category: 'all', source: 'link' });
    await post(p.recordId, { person: p.contactId, action: 'spoken_yes' }).expect(303);
    const [kind, words] = (await flashOf(p.recordId)) ?? [];
    assert.equal(kind, 'error');
    assert.match(words, /asked to stop news/);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, false);
    await post(p.recordId, { person: p.contactId, action: 'spoken_yes', askedAgain: '1' }).expect(303);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, true);
    // Only news restarts: the `all` stop becomes automatic + project updates stops.
    assert.deepEqual((await stopsOf(p.email)).sort(), ['automatic/staff', 'project_updates/staff']);
    assert.equal(await newsStatus(p.email), 'logged');
  });

  test('needs crm.edit; a person on another contact is not found', async () => {
    const p = await makePerson(db);
    const other = await makePerson(db);
    await post(p.recordId, { person: p.contactId, action: 'spoken_yes' }, viewerAgent, viewerCsrf).expect(403);
    await post(p.recordId, { person: other.contactId, action: 'spoken_yes' }).expect(404);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, false);
    // A viewer may look.
    await viewerAgent.get(`/admin/inquiries/contacts/${p.recordId}/email-prefs`).expect(200);
  });
});

// Stop news and an unsubscribe request recorded from a reply: both are stops every
// later news send respects, while automatic emails (replies to their own inquiries)
// still go.
describe('Stop news and Record an unsubscribe request', () => {
  test('Stop news writes a news stop (source staff) and clears the opt-in; automatic emails still go', async () => {
    const p = await makePerson(db, { optIn: true });
    await post(p.recordId, { person: p.contactId, action: 'stop_news' }).expect(303);
    assert.deepEqual(await stopsOf(p.email), ['news/staff']);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, false);
    assert.equal(await newsStatus(p.email), 'suppressed');
    const audit = await db('audit_log').where({ action: 'crm.news_consent', entity_id: String(p.contactId) }).orderBy('id', 'desc').first();
    assert.equal(audit.after.change, 'stop_news');
  });

  test('Record an unsubscribe request writes an `all` stop from mailto; the next news send skips the address', async () => {
    const p = await makePerson(db, { optIn: true });
    await follow(db, { projectId: project.id, contactId: p.contactId, since: new Date() });
    await post(p.recordId, { person: p.contactId, action: 'unsubscribe_request' }).expect(303);
    assert.deepEqual(await stopsOf(p.email), ['all/mailto']);
    assert.equal(await newsStatus(p.email), 'suppressed');
    assert.equal(Number((await db('project_followers').where({ contact_id: p.contactId }).whereNull('stopped_at').count('* as n').first()).n), 0);
    const page = await prefsPage(p.recordId);
    assert.match(page, /Asked to stop<\/dt><dd>all news, project updates and automatic emails/);
    assert.match(page, /by replying “unsubscribe”/);
    assert.doesNotMatch(page, /Record an unsubscribe request<\/button>/, 'nothing left to record');
  });
});

// A follow of a project's updates, listed with its own Stop.
describe('follows', () => {
  test('“Follows {project} since {date}” with Stop', async () => {
    const p = await makePerson(db);
    const id = await follow(db, { projectId: project.id, contactId: p.contactId, since: new Date('2026-11-20T00:00:00Z') });
    assert.match(await prefsPage(p.recordId), new RegExp(`Follows ${project.name} since`));
    await staff.post(`/admin/inquiries/contacts/${p.recordId}/follows/${id}/stop`).type('form').send({ _csrf: csrf, back: 'page' }).expect(303);
    const row = await db('project_followers').where({ id }).first();
    assert.ok(row.stopped_at);
    assert.equal(row.stop_reason, 'staff');
    assert.doesNotMatch(await prefsPage(p.recordId), new RegExp(`Follows ${project.name}`));
    // Another contact's follow cannot be stopped from here.
    const q = await makePerson(db);
    const other = await follow(db, { projectId: project.id, contactId: q.contactId, since: new Date() });
    await staff.post(`/admin/inquiries/contacts/${p.recordId}/follows/${other}/stop`).type('form').send({ _csrf: csrf }).expect(404);
  });
});
