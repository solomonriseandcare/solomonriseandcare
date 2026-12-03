// The unsubscribe pages (final polish D5, R11; src/routes/site/unsubscribe.js): GET has
// no side effect; a mail program's one-click POST (exactly List-Unsubscribe=One-Click,
// form-encoded or multipart) works without a CSRF token and answers 200 when repeated;
// the page's buttons need the visitor token and this site's Origin; every bad link fails
// the same way; bad links are throttled per IP while 200 good one-click POSTs from one
// IP are all honoured; a staff link turns off exactly one alert and never touches
// account mail; a news unsubscribe clears newsletter_opt_in; audit rows hold no address.
//
// How the links work: every automatic email carries a token (made by
// src/services/email-links.js) holding a SHA-256 of the address, a category (news,
// automatic, project_updates with a project, or a staff alert) and the day it was
// made, sealed with AES-256-GCM so it can be neither read nor changed without the key.
// The address itself is never stored by an unsubscribe: email_suppressions keeps the
// same hash, and every later send checks it. Links work for 400 days.
// Set-up: createTestApp with the demo seed, one demo project made real
// (email-mail-fixtures.js), and people and follows made per test. Tokens are made with
// the real makePublicToken / makeStaffToken. Both rate limiters are reset before each
// test so one test's throttling never spills into the next.

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, createUser } from '../helpers/auth.js';
import { makePerson, makeRealProject, follow } from './email-mail-fixtures.js';

const { request, agent, db } = await createTestApp({ files: ['seed-demo.sql'] });
const links = await import('../../src/services/email-links.js');
const email = await import('../../src/services/email.js');
const { resetUnsubscribeLimits, FAILURE_LIMIT, TOKEN_LIMIT } = await import('../../src/routes/site/unsubscribe.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

// What a mail program posts for RFC 8058 one-click unsubscribe; nothing else counts
// as one-click.
const ONE_CLICK = 'List-Unsubscribe=One-Click';
const oneClick = (token) => request.post(`/unsubscribe/${token}`).type('form').send(ONE_CLICK);
// The suppression rows for one address hash, in a compact shape for deepEqual.
const suppressions = async (hash) =>
  (await db('email_suppressions').where({ email_hash: hash }).orderBy('id').select('category', 'project_id', 'source')).map((r) => ({
    category: r.category,
    projectId: r.project_id == null ? null : Number(r.project_id),
    source: r.source,
  }));
const activeFollows = async (contactId) => Number((await db('project_followers').where({ contact_id: contactId }).whereNull('stopped_at').count('* as n').first()).n);

let project;
let otherProjectId;
before(async () => {
  project = await makeRealProject(db);
  otherProjectId = Number((await db('projects').whereNot({ id: project.id }).orderBy('id').first('id')).id);
});
beforeEach(async () => {
  resetUnsubscribeLimits();
  await resetRateLimits();
});

/** A visitor opens the page and presses a button. */
// A person on the page: open it (which sets the visitor's CSRF cookie and token),
// then press a button, optionally without the token or from another site's Origin.
async function pressButton(token, scope, { withToken = true, origin } = {}) {
  const a = agent();
  const page = await a.get(`/unsubscribe/${token}`).expect(200);
  let req = a.post(`/unsubscribe/${token}`).type('form');
  if (origin) req = req.set('Origin', origin);
  return req.send(withToken ? { _csrf: csrfFrom(page.text), scope } : { scope });
}

// GET must change nothing: mail scanners and link previewers open links
// automatically, and a stop must never happen without the person's click.
describe('GET /unsubscribe/:token', () => {
  test('shows what the link stops and two buttons, changes nothing, and is never indexed or cached', async () => {
    const p = await makePerson(db, { optIn: true });
    await follow(db, { projectId: project.id, contactId: p.contactId, since: new Date() });
    const token = links.makePublicToken({ email: p.email, category: 'project_updates', projectId: project.id });
    const before = await db('email_suppressions').count('* as n').first();
    const res = await request.get(`/unsubscribe/${token}`).expect(200);
    assert.ok(res.text.includes(`Stop updates on ${project.name}`));
    assert.match(res.text, /Stop all news and automatic emails from SRCA/);
    assert.match(res.text, /still come/);
    assert.match(res.text, /<meta name="robots" content="noindex, nofollow">/);
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
    assert.match(res.headers['cache-control'], /no-store/);
    // Opening the link (or a scanner opening it) again changes nothing.
    await request.get(`/unsubscribe/${token}`).expect(200);
    await request.head(`/unsubscribe/${token}`).expect(200);
    assert.deepEqual(await db('email_suppressions').count('* as n').first(), before);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, true);
    assert.equal(await activeFollows(p.contactId), 1);
  });

  test('every word on the page is a CMS block (content coverage)', async () => {
    const p = await makePerson(db);
    for (const token of [
      links.makePublicToken({ email: p.email, category: 'news' }),
      links.makePublicToken({ email: p.email, category: 'automatic' }),
      links.makePublicToken({ email: p.email, category: 'project_updates', projectId: project.id }),
      'not-a-link',
    ]) {
      const res = await request.get(`/unsubscribe/${token}`);
      const main = /<main id="main"[^>]*>([\s\S]*)<\/main>/.exec(res.text)[1];
      // Strip every element carrying a CMS key, then no words may be left.
      const leftover = main
        .replace(/<(\w+)[^>]*data-cms-key="[^"]+"[^>]*>[\s\S]*?<\/\1>/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      assert.equal(leftover, '', `${res.status}: words outside the CMS: ${leftover}`);
    }
  });
});

// One-click comes from the mail program, not a browser, so it has no CSRF token.
// It is accepted only with the exact RFC 8058 body, and repeating it is harmless.
describe('one-click POST (RFC 8058)', () => {
  test('a good link stops its own scope without a CSRF token or Origin, and a repeat answers 200', async () => {
    const p = await makePerson(db);
    await follow(db, { projectId: project.id, contactId: p.contactId, since: new Date() });
    await follow(db, { projectId: otherProjectId, contactId: p.contactId, since: new Date() });
    const token = links.makePublicToken({ email: p.email, category: 'project_updates', projectId: project.id });
    const res = await oneClick(token).expect(200);
    assert.equal(res.text, 'OK');
    await oneClick(token).expect(200);
    await oneClick(token).set('Origin', 'https://mail-provider.example').expect(200);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), [{ category: 'project_updates', projectId: project.id, source: 'one_click' }]);
    assert.equal(await activeFollows(p.contactId), 1, 'only that project’s follow stopped');
    const stopped = await db('project_followers').where({ contact_id: p.contactId, project_id: project.id }).first();
    assert.equal(stopped.stop_reason, 'unsubscribe');
  });

  test('a multipart one-click body (RFC 8058’s own example) works too', async () => {
    const p = await makePerson(db);
    const token = links.makePublicToken({ email: p.email, category: 'automatic' });
    const boundary = '---FormBoundaryjWmhtjORrn';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--${boundary}--\r\n`;
    await request.post(`/unsubscribe/${token}`).set('Content-Type', `multipart/form-data; boundary=${boundary}`).send(body).expect(200);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), [{ category: 'automatic', projectId: null, source: 'one_click' }]);
  });

  test('a news one-click sets newsletter_opt_in false for every person with that address; the audit row has no address', async () => {
    const p = await makePerson(db, { optIn: true, email: `News.Reader-${process.pid}@srca-mail-test.org` });
    const token = links.makePublicToken({ email: p.email.toLowerCase(), category: 'news' });
    await oneClick(token).expect(200);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, false);
    const row = await db('audit_log').where({ action: 'email.unsubscribe' }).orderBy('id', 'desc').first();
    const json = JSON.stringify(row).toLowerCase();
    assert.ok(!json.includes(p.email.toLowerCase()), 'no address');
    assert.ok(!json.includes(links.emailHash(p.email)), 'no hash either');
    assert.deepEqual(row.after.contactIds, [p.contactId]);
    assert.equal(row.after.source, 'one_click');
  });

  test('any other body without a token is refused by CSRF, and changes nothing', async () => {
    const p = await makePerson(db);
    const token = links.makePublicToken({ email: p.email, category: 'news' });
    await request.post(`/unsubscribe/${token}`).type('form').send('List-Unsubscribe=One-Click&scope=all').expect(403);
    await request.post(`/unsubscribe/${token}`).type('form').send('List-Unsubscribe=Yes').expect(403);
    await request.post(`/unsubscribe/${token}`).type('form').send({ scope: 'all' }).expect(403);
    await request.post(`/unsubscribe/${token}`).set('Content-Type', 'application/json').send(JSON.stringify({ 'List-Unsubscribe': 'One-Click' })).expect(403);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), []);
  });
});

// The page's own buttons are a normal form: they need the CSRF token and this
// site's Origin, so another site cannot unsubscribe someone by posting the form.
describe('the page’s buttons', () => {
  test('“Stop all” with the visitor token stops everything for the address; “Stop these” only its category', async () => {
    const p = await makePerson(db, { optIn: true });
    await follow(db, { projectId: project.id, contactId: p.contactId, since: new Date() });
    const all = await pressButton(links.makePublicToken({ email: p.email, category: 'automatic' }), 'all');
    assert.equal(all.status, 200);
    assert.match(all.text, /You won’t get news or automatic emails from SRCA any more/);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), [{ category: 'all', projectId: null, source: 'link' }]);
    assert.equal((await db('crm_contacts').where({ id: p.contactId }).first()).newsletter_opt_in, false);
    assert.equal(await activeFollows(p.contactId), 0);

    const q = await makePerson(db);
    const these = await pressButton(links.makePublicToken({ email: q.email, category: 'news' }), 'this');
    assert.equal(these.status, 200);
    assert.deepEqual(await suppressions(links.emailHash(q.email)), [{ category: 'news', projectId: null, source: 'link' }]);
  });

  test('without the visitor token, or from another site, the buttons are refused', async () => {
    const p = await makePerson(db);
    const token = links.makePublicToken({ email: p.email, category: 'news' });
    assert.equal((await pressButton(token, 'all', { withToken: false })).status, 403);
    assert.equal((await pressButton(token, 'all', { origin: 'https://evil.example' })).status, 403);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), []);
  });
});

// Every kind of bad link gets the same 410 page (so the answer reveals nothing about
// why), while one-click always answers 200 OK. Bad links are rate limited per IP; good
// ones are not, so a mail provider sending many real one-clicks is never refused.
describe('bad links', () => {
  function badTokens(address) {
    const good = links.makePublicToken({ email: address, category: 'news' });
    const raw = Buffer.from(good, 'base64url');
    raw[raw.length - 20] ^= 0x01;
    const payload = Buffer.alloc(47);
    payload.writeUInt8(1, 0);
    payload.writeUInt8(1, 1);
    payload.writeUInt8(9, 2); // a category no link has
    payload.writeUInt32BE(Math.floor(Date.now() / 86_400_000), 43);
    const old = links.makePublicToken({ email: address, category: 'news', now: Date.now() - 401 * 86_400_000 });
    return {
      tampered: raw.toString('base64url'),
      otherCategory: links.sealPayload(payload),
      expired: old,
      tooLong: `${good}${'A'.repeat(links.MAX_TOKEN_LENGTH)}`,
      garbage: 'abc',
      truncated: good.slice(0, 40),
    };
  }

  test('tampered, another category, expired, over 256 characters, truncated and garbage all fail the same way', async () => {
    const p = await makePerson(db);
    const bad = badTokens(p.email);
    const answers = [];
    for (const [kind, token] of Object.entries(bad)) {
      const page = await request.get(`/unsubscribe/${token}`);
      assert.equal(page.status, 410, `${kind}: GET`);
      answers.push(page.text);
      const posted = await oneClick(token);
      assert.equal(posted.status, 200, `${kind}: one-click answers like a good link`);
      assert.equal(posted.text, 'OK');
    }
    assert.ok(answers.every((a) => a === answers[0]), 'one page for every kind of bad link');
    assert.match(answers[0], /This link doesn’t work/);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), []);
  });

  test('200 good one-click POSTs from one IP in a minute are all honoured; bad ones from it are throttled', async () => {
    const people = [];
    for (let i = 0; i < 200; i += 1) people.push(`bulk-${process.pid}-${i}@srca-mail-test.org`);
    for (const address of people) {
      const res = await oneClick(links.makePublicToken({ email: address, category: 'news' }));
      assert.equal(res.status, 200);
    }
    const hashes = people.map((a) => links.emailHash(a));
    assert.equal(Number((await db('email_suppressions').whereIn('email_hash', hashes).count('* as n').first()).n), 200, 'every one honoured');

    const statuses = [];
    for (let i = 0; i < FAILURE_LIMIT.max + 3; i += 1) statuses.push((await oneClick(`bad-${i}-${'x'.repeat(40)}`)).status);
    assert.deepEqual(statuses.slice(0, FAILURE_LIMIT.max), Array(FAILURE_LIMIT.max).fill(200));
    assert.deepEqual(statuses.slice(FAILURE_LIMIT.max), [429, 429, 429]);
    assert.equal((await request.get('/unsubscribe/still-bad')).status, 429, 'the page too');
    // A good link from the same address still works.
    const late = 'late-reader@srca-mail-test.org';
    await oneClick(links.makePublicToken({ email: late, category: 'news' })).expect(200);
    await request.get(`/unsubscribe/${links.makePublicToken({ email: late, category: 'automatic' })}`).expect(200);
    assert.deepEqual(await suppressions(links.emailHash(late)), [{ category: 'news', projectId: null, source: 'one_click' }]);
  });
});

// A project removed for good takes its follows with it; its old links must still
// answer cleanly and must not leave a suppression row pointing at a missing project.
describe('a project deleted for good (purged from Recently deleted)', () => {
  /** A bare published project, followed by a new person, with their link; then purged. */
  async function purgedProjectLink() {
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const [focus] = await db('focus_areas').orderBy('id').limit(1).select('id');
    const [province] = await db('provinces').orderBy('id').limit(1).select('id');
    const slug = `purged-${process.pid}-${Math.floor(Math.random() * 1e9)}`;
    const [row] = await db('projects')
      .insert({ slug, name: 'Purged tank', project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Test area', start_date: '2026-01-05', is_published: true })
      .returning('id');
    const projectId = Number(row.id);
    const p = await makePerson(db);
    await follow(db, { projectId, contactId: p.contactId, since: new Date() });
    const token = links.makePublicToken({ email: p.email, category: 'project_updates', projectId });
    await db('projects').where({ id: projectId }).del();
    return { p, token, projectId };
  }

  test('its update links still work: the page, “Stop these”, and one-click all answer 200, and no row points at it', async () => {
    const { p, token, projectId } = await purgedProjectLink();
    assert.equal(await activeFollows(p.contactId), 0, 'the follow went with the project');
    await request.get(`/unsubscribe/${token}`).expect(200);
    const done = await pressButton(token, 'this');
    assert.equal(done.status, 200);
    assert.match(done.text, /data-cms-key="emails\.unsubscribe_page\.done_heading"/);
    const res = await oneClick(token).expect(200);
    assert.equal(res.text, 'OK');
    assert.equal(Number((await db('email_suppressions').where({ project_id: projectId }).count('* as n').first()).n), 0);
    // “Stop all” from the same link still stops everything for the address.
    await pressButton(token, 'all').then((r) => assert.equal(r.status, 200));
    assert.deepEqual(await suppressions(links.emailHash(p.email)), [{ category: 'all', projectId: null, source: 'link' }]);
  });
});

describe('the per-link limit never claims a stop that did not run', () => {
  test('ten one-clicks do not use up the page’s “Stop all”; a button pressed too often gets 429, not “Done”', async () => {
    const p = await makePerson(db, { optIn: true });
    const token = links.makePublicToken({ email: p.email, category: 'news' });
    for (let i = 0; i < TOKEN_LIMIT.max + 1; i += 1) await oneClick(token).expect(200);
    const all = await pressButton(token, 'all');
    assert.equal(all.status, 200);
    assert.match(all.text, /You won’t get news or automatic emails from SRCA any more/);
    assert.deepEqual(await suppressions(links.emailHash(p.email)), [
      { category: 'news', projectId: null, source: 'one_click' },
      { category: 'all', projectId: null, source: 'link' },
    ]);
    // The same button past its own limit: told to wait, never told it worked.
    const q = await makePerson(db);
    const other = links.makePublicToken({ email: q.email, category: 'automatic' });
    for (let i = 0; i < TOKEN_LIMIT.max; i += 1) assert.equal((await pressButton(other, 'this')).status, 200);
    const over = await pressButton(other, 'this');
    assert.equal(over.status, 429);
    assert.doesNotMatch(over.text, /data-cms-key="emails\.unsubscribe_page\.done_heading"/);
  });
});

// A staff alert link turns off that one alert in user_preferences. It never adds a
// suppression, so sign-in alerts and other account mail keep reaching staff.
describe('staff alert links', () => {
  test('turn off exactly one alert, and can never stop account mail', async () => {
    const admin = await createUser({ roles: ['admin'], mfa: false });
    await db('user_preferences').insert({ user_id: admin.id, notify_entries: true });
    const token = links.makeStaffToken({ userId: admin.id, kind: 'inquiries' });
    const page = await request.get(`/unsubscribe/${token}`).expect(200);
    assert.match(page.text, /New inquiries/);
    assert.match(page.text, /Turn off this alert/);
    assert.doesNotMatch(page.text, /Stop all news/);
    await oneClick(token).expect(200);
    const row = await db('user_preferences').where({ user_id: admin.id }).first();
    assert.equal(row.notify_inquiries, false);
    assert.equal(row.notify_entries, true, 'the other alerts are untouched');
    assert.equal(row.notify_weekly_summary, null);
    // "Stop all" with a staff link still turns off only that alert.
    const weekly = links.makeStaffToken({ userId: admin.id, kind: 'weekly_summary' });
    const done = await pressButton(weekly, 'all');
    assert.equal(done.status, 200);
    assert.match(done.text, /This alert is off/);
    const after = await db('user_preferences').where({ user_id: admin.id }).first();
    assert.equal(after.notify_weekly_summary, false);
    assert.equal(after.notify_entries, true);
    assert.deepEqual(await suppressions(links.emailHash(admin.email)), [], 'no suppression for a staff link');
    // Account mail still goes to them.
    email.setEmailTransportForTests({ mode: 'log' });
    const invite = await email.sendEmail({ to: admin.email, templateKey: 'sign_in_alert', data: { name: 'x', when: 'now', link: 'https://solomonriseandcare.org/admin' } });
    assert.equal(invite.status, 'logged');
    email.setEmailTransportForTests();
  });
});
