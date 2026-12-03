// The public side of the University project board (§9.10, §6.3):
//   - portal links: 32 random bytes, only the SHA-256 stored, 90 days, one per
//     application (a new one replaces the old);
//   - the private page with bad, replaced and expired links;
//   - "Email me a new link": sends only to a matching lead contact, answers the same
//     either way, 3 an hour per address and 3 an hour per client;
//   - the application form: fields, the PDF's magic bytes and size, consent, spam
//     controls as for inquiries, the confirmation email with the portal link, and the
//     per-client rate limit refusing before the upload is read;
//   - "Email me a new link" from a bad link can't replace a link issued in the last day;
//   - progress reports: up to 3 files, PDF/JPEG/PNG, 10 MB, no EXIF; never public; only
//     for a milestone whose report is due; replaced files stay board files;
//   - board files stay private (§4) after their application is deleted on the Data
//     screen or their link row is removed: never in the library, the document picker
//     or a viewer's reach;
//   - CRM matching: a new email makes a university record and contact, a known one
//     (any case) adds the application to that contact's record, and a new email under
//     a university name already in the CRM makes a separate record with no automatic
//     "another contact" suggestion and no automatic merge;
//   - the board page: open problems only, examples hidden with show_example_data off,
//     funded teams only when published;
//   - every word on these pages is CMS text or a record's (§8.1), in the states the
//     shared content-coverage test can't reach: a working private link, a report with
//     comments and files, and forms sent back with messages.
//
// How it sets up: createTestApp() gives this file its own throwaway database (schema and
// seed only, no demo data) and the real Express app. Every problem, application and
// milestone is made by the test itself, so each check is about rows it created. Email
// goes to a stand-in SES client that records each message (sesCalls) instead of sending,
// so a test can read the portal link out of the email body. Visitors are cookie-keeping
// supertest agents that pick up a CSRF token from the sign-in page; staff use
// signedInCookie(). Rate limits are reset before each test so tests do not trip each
// other's counters.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';

const { agent, request, db } = await createTestApp();
const portal = await import('../../src/services/portal.js');
const email = await import('../../src/services/email.js');
const { signRenderTime } = await import('../../src/services/spam.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { receiveInquiry } = await import('../../src/services/crm.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { syncRegistry } = await import('../../src/services/cms.js');
const { default: config } = await import('../../src/config.js');

const FIXTURES = new URL('../fixtures/', import.meta.url);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = await readFile(new URL('image.png', FIXTURES));
const JPEG_CLEAN = await readFile(new URL('photo-clean.jpg', FIXTURES));
const JPEG_EXIF = await readFile(new URL('photo-exif-gps.jpg', FIXTURES));
const BOARD = '/get-involved/universities';

// Shared state: seq makes every slug, team and email unique within this process;
// sesCalls collects what the stand-in SES client was asked to send.
let seq = 0;
let pillarId;
const sesCalls = [];

before(async () => {
  await syncRegistry();
  ({ id: pillarId } = await db('pillars').where({ key: 'education' }).first('id'));
  // Delivery goes to a stand-in SES client so each email's text (and its link) can be
  // read; reserved example domains are only logged, so applicants here use .edu.
  email.setEmailTransportForTests({
    mode: 'ses',
    sesClient: {
      send: async (cmd) => {
        sesCalls.push(cmd.input);
        return { MessageId: `ses-${sesCalls.length}` };
      },
    },
  });
});

after(() => email.setEmailTransportForTests());

beforeEach(async () => {
  await resetRateLimits();
});

// ---------------------------------------------------------------------------------
// Helpers

// Applicants use a .edu address: reserved example domains are only logged by the email
// service, never handed to the transport, so their messages would not reach sesCalls.
const uniqueEmail = (label = 'lead') => `${label}-${process.pid}-${++seq}@uni-portal.edu`;

// An open problem taking applications now (opened yesterday, closes in 30 days, with
// funding). Tests override fields to make closed, draft, future or unfunded problems.
async function makeProblem(over = {}) {
  seq += 1;
  const [p] = await db('open_problems')
    .insert({
      slug: `portal-test-${process.pid}-${seq}`,
      title: `Portal test problem ${seq}`,
      summary: 'A problem for the portal tests.',
      details: 'First line of details.\nSecond line of details.',
      pillar_id: pillarId,
      skills_wanted: 'Testing',
      funding_available_usd: 2500,
      applications_open_at: db.raw("now() - interval '1 day'"),
      applications_close_at: db.raw("now() + interval '30 days'"),
      status: 'open',
      ...over,
    })
    .returning(['id', 'slug', 'title']);
  return p;
}

/** A visitor with a session and its CSRF token (the sign-in page renders one for anyone). */
async function visitor() {
  const a = agent();
  const page = await a.get('/login').expect(200);
  return { a, csrf: csrfFrom(page.text) };
}

// The answers a browser would post on the application form, valid by default. The
// form_ts is a render time signed 5 s ago, so the "too fast" spam check passes, and
// website is the empty honeypot.
function answers(over = {}) {
  seq += 1;
  return {
    form_ts: signRenderTime(Date.now() - 5000),
    website: '',
    name: 'Lena Lead',
    email: uniqueEmail(),
    team_name: `Team ${seq}`,
    university: `Portal Test University ${seq}`,
    program: 'Civil engineering',
    faculty_advisor: '',
    team_size: '4',
    country: 'US',
    state: 'UT',
    proposal_summary: `We would design and test a simple water log (${seq}).`,
    requested_amount: '$2,500',
    proposed_start: '2027-01-10',
    proposed_end: '2027-05-01',
    consent: '1',
    ...over,
  };
}

/** POST the application form as a browser would (multipart, token in the address). */
async function apply(problem, over = {}, { file = PDF, filename = 'proposal.pdf', who, keepLimits = false } = {}) {
  if (!keepLimits) await resetRateLimits();
  const v = who ?? (await visitor());
  const sent = answers(over);
  let req = v.a.post(`${portal.APPLY_PATH}/${problem.slug}?_csrf=${encodeURIComponent(v.csrf)}`);
  for (const [k, val] of Object.entries(sent)) if (val !== undefined) req = req.field(k, val);
  if (file) req = req.attach('proposal', file, { filename, contentType: 'application/pdf' });
  const res = await req;
  return { res, sent, visitor: v };
}

const applicationsFor = (address) =>
  db('applications as a').join('crm_contacts as c', 'c.id', 'a.contact_id').where('c.email', address.toLowerCase()).orderBy('a.id').select('a.*');

const tokenIn = (text) => /\/get-involved\/universities\/my\/([A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? null;
const sentTo = (address) => sesCalls.filter((c) => c.Destination.ToAddresses.includes(address.toLowerCase()));

/** An application made through the service, with a token we know. */
async function makeApplication(problem, over = {}) {
  const a = answers(over);
  const out = await portal.submitApplication(
    {
      problemId: problem.id,
      name: a.name,
      email: a.email,
      teamName: a.team_name,
      university: a.university,
      program: a.program,
      teamSize: 3,
      proposalSummary: a.proposal_summary,
      requestedAmountUsd: 1500,
      proposedStart: '2027-02-01',
      proposedEnd: '2027-06-01',
      countryCode: 'NZ',
      consent: true,
      sourcePage: `${portal.APPLY_PATH}/${problem.slug}`,
    },
    { proposal: PDF, proposalName: 'plan.pdf' },
  );
  assert.equal(out.status, 'created');
  return { ...out, email: a.email };
}

/** An approved application with two milestones, as the board's decision would leave it. */
async function fundedApplication(problem) {
  const app = await makeApplication(problem);
  await db('applications').where({ id: app.applicationId }).update({ status: 'approved', decided_at: db.fn.now(), decision_note: 'Funded in two stages.' });
  const milestones = await db('milestones')
    .insert([
      { application_id: app.applicationId, seq: 1, title: 'Survey the tanks', due_date: '2027-03-01', amount_usd: 500, status: 'report_due' },
      { application_id: app.applicationId, seq: 2, title: 'Hand over the tool', due_date: '2027-06-01', amount_usd: 1000, status: 'planned' },
    ])
    .returning(['id', 'seq']);
  return { ...app, milestones: milestones.sort((x, y) => x.seq - y.seq) };
}

/** What the board's "Request changes" leaves (services/board.js reviewProgressReport). */
async function requestChanges(milestoneId, comment) {
  await db('progress_reports').where({ milestone_id: milestoneId }).update({ status: 'changes_requested', reviewer_comment: comment });
  await db('milestones').where({ id: milestoneId }).update({ status: 'report_due' });
}

/** POST a progress report from the private page. */
async function report(token, milestoneId, { body = 'We surveyed six tanks.', files = [], who } = {}) {
  const v = who ?? (await visitor());
  let req = v.a.post(`${portal.portalPath(token)}/milestones/${milestoneId}/report?_csrf=${encodeURIComponent(v.csrf)}`);
  if (body !== undefined) req = req.field('body', body);
  for (const f of files) req = req.attach('files', f.data, { filename: f.name, contentType: f.type });
  return { res: await req, visitor: v };
}

/** "Email me a new link"; `ip` stands in for the client's address (as the load balancer passes it on). */
async function newLink(token, address, { who, ip } = {}) {
  const v = who ?? (await visitor());
  let req = v.a.post(`${portal.portalPath(token)}/new-link`);
  if (ip) req = req.set('X-Forwarded-For', ip);
  const res = await req.type('form').send({ _csrf: v.csrf, email: address });
  return { res, visitor: v };
}

/** The deferred "new link" emails go out just after the answer; wait for them to be logged. */
async function waitForEmails(applicationId, templateKey, count) {
  for (let i = 0; i < 40; i += 1) {
    const rows = await db('email_log').where({ related_type: 'application', related_id: String(applicationId), template_key: templateKey });
    if (rows.length >= count) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  return db('email_log').where({ related_type: 'application', related_id: String(applicationId), template_key: templateKey });
}

/**
 * Visible words outside any data-cms-key / data-cms-source element (§8.1): the shared
 * content-coverage test's rule in short, for pages it can't open (it has no working
 * portal link) or doesn't send back with errors.
 */
function unmarkedWords(html) {
  const doc = parse(html, { comment: false, blockTextElements: { script: true, style: true } });
  const out = [];
  const walk = (node, marked) => {
    if (node.nodeType === 3) {
      const text = node.text.replace(/\s+/g, ' ').trim();
      if (text && /\p{L}/u.test(text) && !marked) out.push(text);
      return;
    }
    // A textarea holds the visitor's own answer being put back, not page text.
    if (node.nodeType === 1 && ['head', 'script', 'style', 'template', 'textarea'].includes(node.rawTagName?.toLowerCase())) return;
    const attrs = node.attributes ?? {};
    const here = marked || 'data-cms-key' in attrs || 'data-cms-source' in attrs;
    for (const child of node.childNodes ?? []) walk(child, here);
  };
  walk(doc.querySelector('body') ?? doc, false);
  return out;
}

async function setShowExamples(on) {
  await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(on) });
  clearSettingsCache();
}

// ---------------------------------------------------------------------------------

// Portal links are bearer secrets: anyone with the link sees the application. These
// tests prove the token is long and random, that the database keeps only its hash (so
// a database leak gives no working links), and that a new link replaces the old one.
describe('portal links (§9.10: 32 random bytes, SHA-256 stored, 90 days)', () => {
  test('a token is 32 random bytes; only its SHA-256 is stored, and it lasts 90 days', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    assert.match(app.token, /^[A-Za-z0-9_-]{43}$/, 'base64url of 32 bytes');
    assert.equal(Buffer.from(app.token, 'base64url').length, portal.TOKEN_BYTES);

    const row = await db('applications').where({ id: app.applicationId }).first('access_token_hash', db.raw("extract(epoch from access_token_expires_at - now()) / 86400 as days_left"));
    assert.equal(row.access_token_hash, createHash('sha256').update(app.token).digest('hex'));
    assert.notEqual(row.access_token_hash, app.token);
    assert.ok(Math.abs(Number(row.days_left) - 90) < 0.01, `expires in 90 days (got ${row.days_left})`);

    // The token is nowhere else either: not in the audit trail, the CRM or the email log.
    const audits = await db('audit_log').where({ entity_type: 'application', entity_id: String(app.applicationId) });
    assert.ok(audits.length > 0);
    assert.ok(!JSON.stringify(audits).includes(app.token), 'the audit row has no token');
    const notes = await db('crm_notes').where({ record_id: app.recordId });
    assert.ok(!JSON.stringify(notes).includes(app.token));
    assert.ok(!JSON.stringify(await db('email_log').where({ related_id: String(app.applicationId) })).includes(app.token));
  });

  test('findByToken: valid, expired, replaced and malformed', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    assert.deepEqual(await portal.findByToken(app.token), { state: 'valid', applicationId: app.applicationId });

    await db('applications').where({ id: app.applicationId }).update({ access_token_expires_at: db.raw("now() - interval '1 second'") });
    assert.deepEqual(await portal.findByToken(app.token), { state: 'expired', applicationId: app.applicationId });

    const fresh = await portal.issueToken(app.applicationId);
    assert.notEqual(fresh.token, app.token);
    assert.equal(fresh.url, `${config.publicBaseUrl}${portal.PORTAL_PATH}/${fresh.token}`);
    assert.deepEqual(await portal.findByToken(fresh.token), { state: 'valid', applicationId: app.applicationId });
    assert.equal((await portal.findByToken(app.token)).state, 'unknown', 'a new link replaces the old one');

    for (const bad of ['', 'short', `${fresh.token}x`, fresh.token.slice(0, 42), null, 42, `${'A'.repeat(42)}=`]) {
      assert.equal((await portal.findByToken(bad)).state, 'unknown', `${String(bad)} is not a token`);
    }
  });
});

// The private page an applicant opens from their email. It must never be cached by a
// proxy or indexed by a search engine, and a dead link must say nothing about the
// application it once belonged to.
describe('the private page (§9.10 applicant portal)', () => {
  test('a working link shows the status, decision note and milestones, and is never cached or indexed', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    const res = await request.get(portal.portalPath(app.token)).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
    assert.match(res.text, new RegExp(problem.title));
    assert.match(res.text, /data-cms-key="universities\.portal\.status\.approved"/);
    assert.match(res.text, /Funded in two stages\./);
    assert.match(res.text, /Survey the tanks/);
    assert.match(res.text, /Hand over the tool/);
    assert.match(res.text, /Due Mar 1, 2027/);
    assert.match(res.text, /Amount: US\$500</);
    assert.ok(!res.text.includes(app.email), "the lead contact's email is not shown");
    // §9.10's order: only the due milestone takes a report; the planned one says when it will.
    assert.equal((res.text.match(/data-report-form/g) ?? []).length, 1);
    const page = parse(res.text);
    assert.ok(page.querySelector(`#milestone-${app.milestones[0].id} form[data-report-form]`));
    assert.ok(page.querySelector(`#milestone-${app.milestones[1].id} [data-cms-key="universities.portal.report.opens_note"]`));
    assert.ok(!page.querySelector(`#milestone-${app.milestones[0].id} [data-cms-key="universities.portal.report.opens_note"]`));
  });

  test('amounts read as the staff screens show them: whole dollars, or two decimals for cents', async () => {
    assert.equal(portal.formatUsd('2500.00'), '2,500');
    assert.equal(portal.formatUsd('1500.50'), '1,500.50');
    assert.equal(portal.formatUsd(0.5), '0.50');
    assert.equal(portal.formatUsd(null), null);
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    await db('milestones').where({ id: app.milestones[1].id }).update({ amount_usd: '1500.50' });
    const res = await request.get(portal.portalPath(app.token)).expect(200);
    assert.match(res.text, /Amount: US\$1,500\.50</);
  });

  test('a bad, replaced or expired link gets the "no longer works" page (410) and the new-link form', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const replaced = app.token;
    const { token } = await portal.issueToken(app.applicationId);
    await db('applications').where({ id: app.applicationId }).update({ access_token_expires_at: db.raw("now() - interval '1 minute'") });
    for (const path of [portal.portalPath('not-a-token'), portal.portalPath('A'.repeat(43)), portal.portalPath(replaced), portal.portalPath(token)]) {
      const res = await request.get(path).expect(410);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.match(res.text, /data-cms-key="universities\.portal\.invalid\.title"/);
      assert.match(res.text, /data-cms-key="universities\.portal\.new_link\.submit"/);
      // The page's one action is a primary button, like every other form's submit (DP-19).
      assert.match(res.text, /<button[^>]*class="button button--primary"[^>]*data-cms-key="universities\.portal\.new_link\.submit"|<button[^>]*data-cms-key="universities\.portal\.new_link\.submit"[^>]*class="button button--primary"/);
      assert.ok(!res.text.includes(problem.title), 'nothing about the application');
    }
  });

  test('posting a report with an expired link goes back to that page and stores nothing', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    await db('applications').where({ id: app.applicationId }).update({ access_token_expires_at: db.raw("now() - interval '1 minute'") });
    const { res } = await report(app.token, app.milestones[0].id, { files: [{ data: PDF, name: 'r.pdf', type: 'application/pdf' }] });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, portal.portalPath(app.token));
    assert.equal((await db('progress_reports').where({ milestone_id: app.milestones[0].id })).length, 0);
  });

  test("a milestone of another application can't be reported through this link", async () => {
    const problem = await makeProblem();
    const mine = await fundedApplication(problem);
    const theirs = await fundedApplication(problem);
    const { res } = await report(mine.token, theirs.milestones[0].id);
    assert.equal(res.status, 404);
    assert.equal((await db('progress_reports').where({ milestone_id: theirs.milestones[0].id })).length, 0);
  });
});

// "Email me a new link" can be used by anyone who types an address, so it must not
// reveal whether the address belongs to an applicant (same answer either way), must not
// let a stranger keep replacing someone's working link, and is rate limited per address
// and per client.
describe('"Email me a new link" (§9.10)', () => {
  test('a matching email (any case) gets a new link; the old one stops working', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const before = sesCalls.length;
    const { res } = await newLink(app.token, app.email.toUpperCase());
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, BOARD);
    await waitForEmails(app.applicationId, 'portal_link', 1);
    const mail = sesCalls.slice(before).find((c) => c.Destination.ToAddresses.includes(app.email));
    assert.ok(mail, 'the new link was emailed to the lead contact');
    const token = tokenIn(mail.Content.Simple.Body.Text.Data);
    assert.ok(token);
    assert.equal((await portal.findByToken(token)).state, 'valid');
    assert.equal((await portal.findByToken(app.token)).state, 'unknown', 'the old link is replaced');
    await request.get(portal.portalPath(token)).expect(200);
  });

  test('a non-matching email gets the same answer, no email, and the link keeps working', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const other = await makeApplication(problem);

    const matching = await newLink(app.token, app.email);
    const before = sesCalls.length;
    const wrong = await newLink(other.token, 'someone-else@uni-portal.edu');
    const notLead = await newLink(other.token, app.email); // a real applicant, but not this application's
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(sesCalls.length, before, 'nothing was sent');
    assert.equal((await portal.findByToken(other.token)).state, 'valid');

    // Same status, destination and words, whatever happened.
    for (const { res } of [wrong, notLead]) {
      assert.equal(res.status, matching.res.status);
      assert.equal(res.headers.location, matching.res.headers.location);
    }
    const shown = async (v) => /data-cms-key="universities\.portal\.new_link\.sent"[^>]*>([^<]+)</.exec((await v.a.get(BOARD).expect(200)).text)?.[1];
    const words = await shown(matching.visitor);
    assert.ok(words);
    assert.equal(await shown(wrong.visitor), words);
    assert.equal(await shown(notLead.visitor), words);
  });

  test('from a replaced or mistyped link, the email finds the applications', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const old = app.token;
    await portal.issueToken(app.applicationId); // the link in the email is now stale
    // ...and the newer link went out more than a day ago (see the next test).
    await db('applications').where({ id: app.applicationId }).update({ access_token_expires_at: db.raw("now() + interval '90 days' - interval '25 hours'") });
    const before = sesCalls.length;
    await newLink(old, app.email);
    await waitForEmails(app.applicationId, 'portal_link', 1);
    const mail = sesCalls.slice(before).find((c) => c.Destination.ToAddresses.includes(app.email));
    assert.ok(mail);
    assert.equal((await portal.findByToken(tokenIn(mail.Content.Simple.Body.Text.Data))).applicationId, app.applicationId);
  });

  test('without the current link, a link issued in the last day is left alone (same answer)', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const before = sesCalls.length;
    const auditsBefore = await db('audit_log').where({ action: 'application.portal_link', entity_id: String(app.applicationId) });
    // Someone who only knows the lead contact's email, from any bad-link page.
    for (const bad of ['A'.repeat(43), 'not-a-token']) {
      const { res } = await newLink(bad, app.email);
      assert.equal(res.status, 303);
      assert.equal(res.headers.location, BOARD, 'the same answer as when a link is sent');
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(sesCalls.length, before, 'nothing was sent');
    assert.equal((await portal.findByToken(app.token)).state, 'valid', 'the working link still works');
    await request.get(portal.portalPath(app.token)).expect(200);
    const auditsAfter = await db('audit_log').where({ action: 'application.portal_link', entity_id: String(app.applicationId) });
    assert.equal(auditsAfter.length, auditsBefore.length, 'no link was issued');

    // A day later the same request replaces it (a lost link can always be replaced).
    await resetRateLimits(); // 3 an hour per address; this test is about the cooldown
    await db('applications').where({ id: app.applicationId }).update({ access_token_expires_at: db.raw("now() + interval '90 days' - interval '25 hours'") });
    await newLink('A'.repeat(43), app.email);
    await waitForEmails(app.applicationId, 'portal_link', 1);
    assert.equal((await portal.findByToken(app.token)).state, 'unknown');

    // Whoever holds the current link may replace it at once (a link that leaked).
    const mail = sentTo(app.email).at(-1);
    const current = tokenIn(mail.Content.Simple.Body.Text.Data);
    assert.equal((await portal.findByToken(current)).state, 'valid');
    await newLink(current, app.email);
    await waitForEmails(app.applicationId, 'portal_link', 2);
    assert.equal((await portal.findByToken(current)).state, 'unknown');
  });

  test('3 requests an hour per address, then 429; the limit does not depend on a match', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const stranger = 'nobody-applied@uni-portal.edu';
    // Each request from another client, so only the per-address limit is in play.
    let n = 0;
    const ip = () => `203.0.113.${++n}`;
    for (let i = 0; i < 3; i += 1) assert.equal((await newLink('not-a-token', stranger, { ip: ip() })).res.status, 303);
    assert.equal((await newLink('not-a-token', stranger, { ip: ip() })).res.status, 429);
    for (let i = 0; i < 3; i += 1) assert.equal((await newLink(app.token, app.email, { ip: ip() })).res.status, 303);
    assert.equal((await newLink(app.token, app.email, { ip: ip() })).res.status, 429);
  });

  test('and 3 an hour per client: a new address each time does not get round it', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const before = sesCalls.length;
    for (let i = 0; i < 3; i += 1) assert.equal((await newLink('not-a-token', `probe-${i}@uni-portal.edu`, { ip: '198.51.100.20' })).res.status, 303);
    // The 4th from that client is refused, even for a real applicant's address...
    assert.equal((await newLink(app.token, app.email, { ip: '198.51.100.20' })).res.status, 429);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(sesCalls.length, before, 'nothing was sent');
    assert.equal((await portal.findByToken(app.token)).state, 'valid', 'the refused request replaced no link');
    // ...while another client is unaffected.
    assert.equal((await newLink(app.token, app.email, { ip: '198.51.100.21' })).res.status, 303);
    await waitForEmails(app.applicationId, 'portal_link', 1);
  });

  test('a malformed address comes back with a message and sends nothing', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const { res, visitor: v } = await newLink(app.token, 'not an email');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `${portal.portalPath(app.token)}#new-link`);
    const page = await v.a.get(portal.portalPath(app.token)).expect(200);
    assert.match(page.text, /data-cms-key="universities\.portal\.new_link\.errors\.email"/);
    assert.equal((await portal.findByToken(app.token)).state, 'valid');
  });
});

// The public application form. It is multipart (it carries the proposal PDF), so these
// tests cover the byte-level file checks, the inquiry form's spam rules reused here,
// the duplicate-submission guard and the rate limits that must run before the upload
// is read.
describe('the application form (§9.10)', () => {
  test('a complete application is stored, its PDF kept private, and the lead contact emailed the portal link', async () => {
    const problem = await makeProblem();
    const { res, sent, visitor: v } = await apply(problem, { faculty_advisor: 'Dr Advisor' }, { filename: 'C:\\Users\\lena\\Our proposal.pdf' });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, BOARD);
    const board = await v.a.get(BOARD).expect(200);
    assert.match(board.text, /data-cms-key="universities\.apply\.success"/);

    const [app] = await applicationsFor(sent.email);
    assert.ok(app);
    assert.equal(app.problem_id, problem.id);
    assert.equal(app.status, 'submitted');
    assert.equal(app.team_name, sent.team_name);
    assert.equal(app.faculty_advisor, 'Dr Advisor');
    assert.equal(app.team_size, 4);
    assert.equal(Number(app.requested_amount_usd), 2500);
    assert.equal(app.proposed_start, '2027-01-10');
    assert.equal(app.is_published, false);

    const files = await db('application_files as f').join('media as m', 'm.id', 'f.media_id').where('f.application_id', app.id).select('m.*');
    assert.equal(files.length, 1);
    assert.equal(files[0].kind, 'document');
    assert.equal(files[0].mime_type, 'application/pdf');
    assert.equal(files[0].keep_internal, true);
    assert.equal(files[0].caption, 'Our proposal.pdf', 'the name without the folder');
    await request.get(`/media/${files[0].id}`).expect(404);
    // §4: the board is for admins (since R23; it was admins and editors), so a viewer or a
    // Website editor can't fetch its files either.
    const { cookie: viewer } = await signedInCookie(['viewer']);
    const { cookie: websiteEditor } = await signedInCookie(['editor']);
    const { cookie: admin } = await signedInCookie(['admin']);
    await request.get(`/media/${files[0].id}`).set('Cookie', viewer).expect(404);
    await request.get(`/media/${files[0].id}`).set('Cookie', websiteEditor).expect(404);
    await request.get(`/media/${files[0].id}`).set('Cookie', admin).expect(200);

    const mail = sentTo(sent.email).at(-1);
    assert.ok(mail, 'confirmation sent');
    assert.match(mail.Content.Simple.Subject.Data, new RegExp(problem.title));
    assert.match(mail.Content.Simple.Body.Text.Data, /^Hello Lena Lead,/);
    const token = tokenIn(mail.Content.Simple.Body.Text.Data);
    assert.equal((await portal.findByToken(token)).applicationId, app.id);
    const log = await db('email_log').where({ related_type: 'application', related_id: String(app.id) }).first();
    assert.equal(log.template_key, 'applicant_confirmation');
  });

  test('missing answers and consent come back with messages and the answers kept', async () => {
    const problem = await makeProblem();
    const { res, sent, visitor: v } = await apply(problem, { name: '', team_size: '0', requested_amount: 'lots', proposed_end: '2026-12-01', consent: undefined, state: '' });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `${portal.APPLY_PATH}/${problem.slug}#apply-errors`);
    const page = await v.a.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200);
    for (const key of ['name', 'team_size', 'requested_amount', 'proposed_end', 'consent', 'state', 'proposal_again']) {
      assert.match(page.text, new RegExp(`data-cms-key="universities\\.apply\\.errors\\.${key}"`), key);
    }
    assert.ok(page.text.includes(`value="${sent.team_name}"`), 'answers kept');
    assert.equal((await applicationsFor(sent.email)).length, 0);
  });

  test('dates outside 2020–2040 (a mistyped year) come back as messages under the date boxes', async () => {
    const problem = await makeProblem();
    const cases = [
      { over: { proposed_start: '2027-01-01', proposed_end: '2041-01-01' }, errors: ['proposed_end'] },
      { over: { proposed_start: '2019-06-01', proposed_end: '2027-01-01' }, errors: ['proposed_start'] },
      { over: { proposed_start: '0202-01-10', proposed_end: '0202-05-01' }, errors: ['proposed_start', 'proposed_end'] },
    ];
    for (const c of cases) {
      const { res, sent, visitor: v } = await apply(problem, c.over);
      assert.equal(res.status, 303, JSON.stringify(c.over));
      assert.equal(res.headers.location, `${portal.APPLY_PATH}/${problem.slug}#apply-errors`);
      const page = await v.a.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200);
      for (const key of c.errors) assert.match(page.text, new RegExp(`data-cms-key="universities\\.apply\\.errors\\.${key}"`), key);
      assert.ok(page.text.includes(`value="${sent.team_name}"`), 'answers kept');
      assert.equal((await applicationsFor(sent.email)).length, 0);
    }
    const form = await request.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200);
    assert.match(form.text, /id="app-proposed_start"[^>]*min="2020-01-01" max="2040-12-31"|min="2020-01-01" max="2040-12-31"[^>]*id="app-proposed_start"/);
  });

  test('the proposal must be a PDF by its bytes, and at most 10 MB', async () => {
    const problem = await makeProblem();
    const cases = [
      { file: null, error: 'proposal' },
      { file: PNG, filename: 'looks-like.pdf', error: 'proposal_type' },
      { file: Buffer.from('just text, not a PDF'), error: 'proposal_type' },
      { file: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024)]), error: 'proposal_size' },
    ];
    for (const c of cases) {
      const { res, sent, visitor: v } = await apply(problem, {}, { file: c.file, filename: c.filename ?? 'p.pdf' });
      assert.equal(res.status, 303, c.error);
      const page = await v.a.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200);
      assert.match(page.text, new RegExp(`data-cms-key="universities\\.apply\\.errors\\.${c.error}"`), c.error);
      assert.equal((await applicationsFor(sent.email)).length, 0, c.error);
    }
  });

  test('spam controls as for inquiries: flagged in the CRM, nothing on the board, nobody emailed, same thank-you', async () => {
    const problem = await makeProblem();
    const cases = [{ website: 'https://spam.example' }, { form_ts: signRenderTime(Date.now() - 500) }, { form_ts: 'forged.stamp' }, { name: 'Visit https://spam.example' }];
    for (const over of cases) {
      const before = sesCalls.length;
      const { res, sent } = await apply(problem, over);
      assert.equal(res.status, 303);
      assert.equal(res.headers.location, BOARD, 'the same answer as a real application');
      assert.equal((await applicationsFor(sent.email)).length, 0);
      const inquiry = await db('inquiries as i').join('crm_contacts as c', 'c.id', 'i.contact_id').where('c.email', sent.email).first('i.is_spam', 'i.spam_reason', 'i.message');
      assert.equal(inquiry?.is_spam, true, JSON.stringify(over));
      assert.match(inquiry.message, new RegExp(problem.title));
      assert.equal(sesCalls.length, before, 'no email');
    }
  });

  test('the same proposal twice within 10 minutes is one application; from another address it is spam', async () => {
    const problem = await makeProblem();
    const first = await apply(problem);
    const again = await apply(problem, { email: first.sent.email, proposal_summary: first.sent.proposal_summary }, { who: first.visitor });
    assert.equal(again.res.status, 303);
    assert.equal((await applicationsFor(first.sent.email)).length, 1);
    assert.equal(sentTo(first.sent.email).length, 1, 'one confirmation');

    const copy = await apply(problem, { proposal_summary: first.sent.proposal_summary });
    assert.equal((await applicationsFor(copy.sent.email)).length, 0);
    const inquiry = await db('inquiries as i').join('crm_contacts as c', 'c.id', 'i.contact_id').where('c.email', copy.sent.email).first('i.is_spam', 'i.spam_reason');
    assert.equal(inquiry.is_spam, true);
    assert.match(inquiry.spam_reason, /^repeated_message/);
  });

  test('rate limits: 3 an hour per email; the 429 says when to come back', async () => {
    const problem = await makeProblem();
    const address = uniqueEmail('limited');
    await resetRateLimits();
    for (let i = 0; i < 3; i += 1) {
      const { res } = await apply(problem, { email: address, proposal_summary: `Different proposal ${i}` }, { keepLimits: true });
      assert.equal(res.status, 303);
    }
    const { res } = await apply(problem, { email: address, proposal_summary: 'A fourth' }, { keepLimits: true });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers['retry-after']) > 0, 'Retry-After, though the per-email limit sends no RateLimit headers');
    assert.doesNotMatch(String(res.headers['ratelimit-policy'] ?? ''), /q=3;/, 'the per-email budget is not advertised');
    assert.equal((await applicationsFor(address)).length, 3);
  });

  test('rate limits: send-backs are handed back, so nobody can block an applicant with invalid posts (BB-3, BB-4, FP-1)', async () => {
    const problem = await makeProblem();
    const address = uniqueEmail('bounced');
    await resetRateLimits();
    // Six posts naming the address, each sent back for fixing (no team name): none of
    // them is counted against the address's 3 or the client's 5.
    for (let i = 0; i < 6; i += 1) {
      const { res } = await apply(problem, { email: address, team_name: '' }, { keepLimits: true });
      assert.equal(res.status, 303);
      assert.match(res.headers.location, /#apply-errors$/);
    }
    for (let i = 0; i < 3; i += 1) {
      const { res } = await apply(problem, { email: address, proposal_summary: `Fixed proposal ${i}` }, { keepLimits: true });
      assert.equal(res.headers.location, BOARD, `accepted post ${i}`);
    }
    assert.equal((await applicationsFor(address)).length, 3);
  });

  test('rate limits: the inquiry form keeps its own counts (BB-3)', async () => {
    const problem = await makeProblem();
    await resetRateLimits();
    const v = await visitor();
    // 31 inquiry posts from this client: past the inquiry form's 30-an-hour cap.
    const inquiry = () => v.a.post('/inquiries').type('form').send({ _csrf: v.csrf, form_mode: 'contact', source_page: '/contact', name: 'Lena' });
    for (let i = 0; i < 30; i += 1) assert.equal((await inquiry()).status, 303);
    assert.equal((await inquiry()).status, 429);
    const { res, sent } = await apply(problem, {}, { who: v, keepLimits: true });
    assert.equal(res.headers.location, BOARD, 'the same client can still apply');
    assert.equal((await applicationsFor(sent.email)).length, 1);
  });

  // Final polish call 26 (team lane, R27): the public forms' limit is FORM_POSTS_PER_HOUR
  // (20, was 5) per network; applications share it.
  test('rate limits: FORM_POSTS_PER_HOUR an hour per client, refused before the upload is read', async () => {
    const { FORM_POSTS_PER_HOUR } = await import('../../src/middleware/rateLimits.js');
    const problem = await makeProblem();
    await resetRateLimits();
    for (let i = 0; i < FORM_POSTS_PER_HOUR; i += 1) {
      const { res } = await apply(problem, {}, { keepLimits: true });
      assert.equal(res.status, 303);
    }
    // A body multer could not even parse: answered 429 rather than as a broken upload,
    // so the limit ran before a byte of the upload was read.
    const v = await visitor();
    const res = await v.a
      .post(`${portal.APPLY_PATH}/${problem.slug}?_csrf=${encodeURIComponent(v.csrf)}`)
      .set('Content-Type', 'multipart/form-data; boundary=----srca')
      .send('------srca\r\nContent-Disposition: form-data; name="proposal"; filename="p.pdf"\r\n\r\n%PDF-1.4 cut off');
    assert.equal(res.status, 429);
    // The inquiry form's counts are its own: the same client's contact form is answered.
    const contact = await v.a.post('/inquiries').type('form').send({ _csrf: v.csrf, form_mode: 'contact', source_page: '/contact', name: 'Lena' });
    assert.equal(contact.status, 303);
  });

  // Team review (team-requests 15): a cut-off multipart body under the limit answers 400,
  // not 500.
  test('a multipart body cut off before its closing boundary answers 400', async () => {
    const problem = await makeProblem();
    await resetRateLimits();
    const v = await visitor();
    const res = await v.a
      .post(`${portal.APPLY_PATH}/${problem.slug}?_csrf=${encodeURIComponent(v.csrf)}`)
      .set('Content-Type', 'multipart/form-data; boundary=----srca')
      .send('------srca\r\nContent-Disposition: form-data; name="proposal"; filename="p.pdf"\r\n\r\n%PDF-1.4 cut off');
    assert.equal(res.status, 400);
  });

  test('a closed, draft or unknown problem takes no application', async () => {
    const closed = await makeProblem({ status: 'closed' });
    const ended = await makeProblem({ applications_close_at: db.raw("now() - interval '1 minute'") });
    const draft = await makeProblem({ status: 'draft' });

    const page = await request.get(`${portal.APPLY_PATH}/${closed.slug}`).expect(200);
    assert.match(page.text, /data-cms-key="universities\.apply\.closed"/);
    assert.ok(!page.text.includes('data-apply-form'));
    for (const p of [closed, ended]) {
      const { res, sent } = await apply(p);
      assert.equal(res.status, 303);
      assert.equal(res.headers.location, `${portal.APPLY_PATH}/${p.slug}`);
      assert.equal((await applicationsFor(sent.email)).length, 0);
    }
    await request.get(`${portal.APPLY_PATH}/${draft.slug}`).expect(404);
    assert.equal((await apply(draft)).res.status, 404);
    await request.get(`${portal.APPLY_PATH}/no-such-problem`).expect(404);
  });
});

// Each application lands in the CRM. A known email (any case, or a second address on a
// contact) joins the existing contact; a new one makes a university record. Records are
// never merged automatically. (The assertion message below still says "staff merge by
// hand"; the manual Merge left the screens in the final polish, DECISIONS §80 note.)
describe('CRM matching for applicants (§9.10 "creates or matches a CRM record and contact")', () => {
  test('a new email creates a university record named after the university, with the applicant as primary contact', async () => {
    const problem = await makeProblem();
    const { sent } = await apply(problem, { country: 'AU', state: 'UT' });
    const [app] = await applicationsFor(sent.email);
    const record = await db('crm_records').where({ id: app.record_id }).first();
    assert.equal(record.display_name, sent.university);
    assert.equal(record.record_kind, 'organization');
    assert.equal(record.relationship_type, 'university');
    assert.equal(record.status, 'new');
    assert.equal(record.country_code, 'AU');
    assert.equal(record.region, null, 'a state only for US universities');
    const contact = await db('crm_contacts').where({ id: app.contact_id }).first();
    assert.equal(contact.record_id, record.id);
    assert.equal(contact.name, sent.name);
    assert.equal(contact.email, sent.email);
    assert.equal(contact.is_primary, true);
    const notes = await db('crm_notes').where({ record_id: record.id, kind: 'system' });
    const line = notes.find((n) => n.body.includes(problem.title) && n.body.includes(`#${app.id}`));
    assert.ok(line);
    // Final polish R55: it names the team and the problem, so only people who may open the
    // board see it (the contact timeline leaves board_only notes out for the rest).
    assert.equal(line.board_only, true, 'the application line is flagged board_only');
  });

  test('a known contact (matched by email, any case) gets the application on their own record', async () => {
    const problem = await makeProblem();
    const address = uniqueEmail('known');
    const inquiry = await receiveInquiry({
      type: 'donor',
      name: 'Known Person',
      email: address,
      countryCode: 'US',
      region: 'CA',
      pillarKeys: ['education'],
      supportKeys: ['funding'],
      message: 'I would like to help.',
      consent: true,
      sourcePage: '/contact',
    });
    const recordsBefore = (await db('crm_records').count({ n: '*' }).first()).n;
    const { sent } = await apply(problem, { email: address.toUpperCase() });
    const [app] = await applicationsFor(address);
    assert.ok(app, `matched ${sent.email}`);
    assert.equal(app.record_id, inquiry.recordId);
    assert.equal(app.contact_id, inquiry.contactId);
    assert.equal((await db('crm_records').count({ n: '*' }).first()).n, recordsBefore, 'no new record');
    const record = await db('crm_records').where({ id: inquiry.recordId }).first();
    assert.equal(record.display_name, 'Known Person', "staff's record is left as it was");
    assert.equal(record.relationship_type, 'donor');
  });

  test('a new email under a university name already in the CRM: a separate contact, nothing detected automatically', async () => {
    const problem = await makeProblem();
    const first = await apply(problem);
    const second = await apply(problem, { name: 'Alan Second', university: `  ${first.sent.university.toUpperCase()} ` });
    const [a1] = await applicationsFor(first.sent.email);
    const [a2] = await applicationsFor(second.sent.email);
    assert.notEqual(a2.record_id, a1.record_id, 'never merged automatically: staff merge by hand');
    assert.ok(!(await db('crm_notes').where({ record_id: a2.record_id })).some((n) => n.body.includes('another contact')), 'no suggestion');
    const auditRow = await db('audit_log').where({ action: 'application.submit', entity_id: String(a2.id) }).first('after');
    assert.equal(auditRow.after.suggestedRecordId, null);
    assert.deepEqual((await db('crm_contact_emails').where({ record_id: a2.record_id })).map((e) => [e.email, e.is_primary]), [[second.sent.email, true]]);
  });

  test('an applicant who writes from a second address of a known contact joins that contact', async () => {
    const problem = await makeProblem();
    const first = await apply(problem);
    const [a1] = await applicationsFor(first.sent.email);
    const extra = `second-${first.sent.email}`;
    await db('crm_contact_emails').insert({ record_id: a1.record_id, email: extra, is_primary: false });
    const p2 = await makeProblem();
    await db('settings').insert({ key: 'notification_email', value: JSON.stringify('team-inbox@srca-team.net') }).onConflict('key').merge();
    (await import('../../src/services/settings.js')).clearSettingsCache();
    try {
      await apply(p2, { email: extra, name: 'Second Address' });
    } finally {
      await db('settings').where({ key: 'notification_email' }).update({ value: JSON.stringify(null) });
      (await import('../../src/services/settings.js')).clearSettingsCache();
    }
    const [a2] = await applicationsFor(extra);
    assert.equal(a2.record_id, a1.record_id);
    const staffAlert = await db('email_log').where({ template_key: 'application_notification', related_type: 'application', related_id: String(a2.id), to_email: 'team-inbox@srca-team.net' }).first();
    assert.ok(staffAlert, 'the team inbox is told about a new application');
  });

  test("an applicant's second application uses the same record and contact", async () => {
    const p1 = await makeProblem();
    const p2 = await makeProblem();
    const first = await apply(p1);
    await apply(p2, { email: first.sent.email, university: 'Another name for it' });
    const apps = await applicationsFor(first.sent.email);
    assert.equal(apps.length, 2);
    assert.equal(apps[0].record_id, apps[1].record_id);
    assert.equal(apps[0].contact_id, apps[1].contact_id);
  });
});

// Funded teams report progress on each milestone from their private page. Files are
// checked by their bytes, photos with EXIF (which can hold GPS) are refused, and every
// file stays private to the board.
describe('progress reports (§9.10: text plus up to 3 files, PDF, JPEG or PNG, ≤ 10 MB)', () => {
  test('a report with a PDF and photos is stored privately and moves the milestone to report_submitted', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    const m = app.milestones[0];
    const { res, visitor: v } = await report(app.token, m.id, {
      files: [
        { data: PDF, name: 'report.pdf', type: 'application/pdf' },
        { data: PNG, name: 'site.png', type: 'image/png' },
        { data: JPEG_CLEAN, name: 'tank.jpg', type: 'image/jpeg' },
      ],
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `${portal.portalPath(app.token)}#milestone-${m.id}`);
    const page = await v.a.get(portal.portalPath(app.token)).expect(200);
    assert.match(page.text, /data-cms-key="universities\.portal\.report\.success"/);
    assert.match(page.text, /We surveyed six tanks\./);
    assert.match(page.text, /tank\.jpg/);

    const r = await db('progress_reports').where({ milestone_id: m.id }).first();
    assert.equal(r.status, 'submitted');
    assert.equal((await db('milestones').where({ id: m.id }).first('status')).status, 'report_submitted');
    const media = await db('progress_report_files as f').join('media as md', 'md.id', 'f.media_id').where('f.progress_report_id', r.id).select('md.*');
    assert.deepEqual(media.map((x) => x.mime_type).sort(), ['application/pdf', 'image/jpeg', 'image/png']);
    for (const x of media) {
      assert.equal(x.keep_internal, true);
      assert.equal(x.kind, x.mime_type === 'application/pdf' ? 'document' : 'site_image');
      await request.get(`/media/${x.id}`).expect(404);
    }
    const audits = await db('audit_log').where({ action: 'progress_report.submit', entity_id: String(r.id) });
    assert.equal(audits[0].actor_label, `applicant #${app.applicationId}`);
    // Final polish R55: the CRM line names the milestone and the application: board_only.
    const appRow = await db('applications').where({ id: app.applicationId }).first('record_id');
    const line = await db('crm_notes').where({ record_id: appRow.record_id, kind: 'system' }).where('body', 'like', 'A progress report arrived%').first();
    assert.equal(line?.board_only, true, 'the progress report line is flagged board_only');
  });

  test('files are checked: kind by their bytes, size, count, and no EXIF in photos', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    const m = app.milestones[0];
    const cases = [
      { files: [{ data: JPEG_EXIF, name: 'gps.jpg', type: 'image/jpeg' }], error: 'file_metadata' },
      { files: [{ data: Buffer.from('GIF89a......'), name: 'x.gif', type: 'image/gif' }], error: 'file_type' },
      { files: [{ data: Buffer.from('not really'), name: 'x.pdf', type: 'application/pdf' }], error: 'file_type' },
      { files: Array.from({ length: 4 }, (_, i) => ({ data: PDF, name: `r${i}.pdf`, type: 'application/pdf' })), error: 'files_count' },
      { files: [{ data: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024)]), name: 'big.pdf', type: 'application/pdf' }], error: 'file_size' },
      { body: '', files: [], error: 'body' },
    ];
    for (const c of cases) {
      const { res, visitor: v } = await report(app.token, m.id, { body: c.body, files: c.files });
      assert.equal(res.status, 303, c.error);
      const page = await v.a.get(portal.portalPath(app.token)).expect(200);
      assert.match(page.text, new RegExp(`data-cms-key="universities\\.portal\\.report\\.errors\\.${c.error}"`), c.error);
      assert.equal((await db('progress_reports').where({ milestone_id: m.id })).length, 0, c.error);
    }
  });

  test('one report per milestone: sending again only after "Request changes", and new files replace the old', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    const m = app.milestones[0];
    await report(app.token, m.id, { files: [{ data: PDF, name: 'first.pdf', type: 'application/pdf' }] });
    const r = await db('progress_reports').where({ milestone_id: m.id }).first();

    // A repeat of the same report (a double click) is accepted quietly; a different one isn't.
    assert.equal((await report(app.token, m.id)).res.status, 303);
    const { visitor: v } = await report(app.token, m.id, { body: 'Something else entirely.' });
    const page = await v.a.get(portal.portalPath(app.token)).expect(200);
    assert.match(page.text, /data-cms-key="universities\.portal\.report\.errors\.not_open"/);
    assert.equal((await db('progress_reports').where({ id: r.id }).first()).body, 'We surveyed six tanks.');

    await requestChanges(m.id, 'Please add photos.');
    const shown = await request.get(portal.portalPath(app.token)).expect(200);
    assert.match(shown.text, /Please add photos\./);
    assert.match(shown.text, /data-cms-key="universities\.portal\.report\.resend_note"/);

    const oldFiles = (await db('progress_report_files').where({ progress_report_id: r.id })).map((f) => f.media_id);
    await report(app.token, m.id, { body: 'Now with a photo.', files: [{ data: PNG, name: 'photo.png', type: 'image/png' }] });
    const after = await db('progress_reports').where({ milestone_id: m.id });
    assert.equal(after.length, 1, 'still one report');
    assert.equal(after[0].status, 'submitted');
    assert.equal(after[0].body, 'Now with a photo.');
    const files = await db('progress_report_files as f').join('media as md', 'md.id', 'f.media_id').where('f.progress_report_id', r.id).select('f.media_id', 'md.deleted_at');
    const current = files.filter((f) => !f.deleted_at);
    assert.equal(current.length, 1);
    assert.ok(!oldFiles.includes(current[0].media_id));
    assert.ok((await db('media').where({ id: oldFiles[0] }).first('deleted_at')).deleted_at, 'the replaced file is soft-deleted');
    // ...but still linked to the report, so it stays a board file (§4): not for viewers,
    // not in the media library, and listed as removed for staff.
    assert.ok(files.some((f) => f.media_id === oldFiles[0]), 'the replaced file keeps its link row');
    const { cookie: viewer } = await signedInCookie(['viewer']);
    // The board's staff are admins since R23.
    const { cookie: editor } = await signedInCookie(['admin']);
    await request.get(`/media/${oldFiles[0]}`).set('Cookie', viewer).expect(404);
    await request.get(`/media/${current[0].media_id}`).set('Cookie', viewer).expect(404);
    await request.get(`/media/${oldFiles[0]}`).set('Cookie', editor).expect(200);
    const resent = await request.get(portal.portalPath(app.token)).expect(200);
    assert.match(resent.text, /photo\.png/);
    assert.ok(!resent.text.includes('first.pdf'), 'the team sees only the files under review');
    const audit = await db('audit_log').where({ action: 'progress_report.resubmit', entity_id: String(r.id) }).first('before');
    assert.deepEqual(audit.before.fileIds, oldFiles);
  });

  test('no report before approval, before the milestone is due, or for a finished or cancelled milestone', async () => {
    const problem = await makeProblem();
    const pending = await makeApplication(problem);
    const [ms] = await db('milestones').insert({ application_id: pending.applicationId, seq: 1, title: 'Early', due_date: '2027-03-01', amount_usd: 0, status: 'planned' }).returning(['id']);
    const page = await request.get(portal.portalPath(pending.token)).expect(200);
    assert.ok(!page.text.includes('data-report-form'));
    await report(pending.token, ms.id);
    assert.equal((await db('progress_reports').where({ milestone_id: ms.id })).length, 0);

    for (const status of ['planned', 'report_submitted', 'approved', 'funds_released', 'cancelled']) {
      assert.equal(portal.canReport('approved', status, null), false, status);
    }
    assert.equal(portal.canReport('approved', 'report_due', null), true);
    assert.equal(portal.canReport('approved', 'report_submitted', 'submitted'), false);
    // "Request changes" puts the milestone back to report_due (services/board.js).
    assert.equal(portal.canReport('approved', 'report_due', 'changes_requested'), true);
    assert.equal(portal.canReport('approved', 'report_due', 'accepted'), false);
    assert.equal(portal.canReport('declined', 'report_due', null), false);

    // A planned milestone of an approved team: the POST is refused like the page.
    const funded = await fundedApplication(problem);
    const planned = funded.milestones[1];
    const { res, visitor: v } = await report(funded.token, planned.id);
    assert.equal(res.status, 303);
    assert.equal((await db('progress_reports').where({ milestone_id: planned.id })).length, 0);
    assert.equal((await db('milestones').where({ id: planned.id }).first('status')).status, 'planned');
    const back = await v.a.get(portal.portalPath(funded.token)).expect(200);
    assert.match(back.text, /data-cms-key="universities\.portal\.report\.errors\.not_open"/);
  });
});

// Files sent through the portal (proposals and report files) belong to the University
// board, which only admins may open (§4, R23). They must never leak into the media
// library, the Accountability document picker or a viewer's reach, even after the
// application is deleted or its link row is removed by hand.
describe('board files stay private (§4: the board is for admins; R23 took it from editors)', () => {
  async function staff(roles) {
    const { cookie } = await signedInCookie(roles);
    const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
    return { cookie, csrf: res.body.csrfToken };
  }

  /** Is this file anywhere a viewer or the Accountability page could reach it? */
  async function reachable(id, { admin, editor, viewer }) {
    const caption = `board-file-${id}.pdf`;
    await db('media').where({ id }).update({ caption });
    const listed = await request.get(`/api/admin/media?filter=all&q=${encodeURIComponent(caption)}`).set('Cookie', admin.cookie).expect(200);
    // The PDFs an Accountability document may point at (Website → Accountability).
    const { listDocumentFiles } = await import('../../src/services/media.js');
    const picker = await listDocumentFiles();
    await request.get('/api/admin/documents').set('Cookie', editor.cookie).expect(200);
    return {
      inLibrary: listed.body.total > 0,
      libraryItem: (await request.get(`/api/admin/media/${id}`).set('Cookie', admin.cookie)).status,
      inDocumentPicker: picker.some((f) => f.id === id),
      forViewer: (await request.get(`/media/${id}`).set('Cookie', viewer.cookie)).status,
      forEditor: (await request.get(`/media/${id}`).set('Cookie', editor.cookie)).status,
    };
  }
  const PRIVATE = { inLibrary: false, libraryItem: 404, inDocumentPicker: false, forViewer: 404, forEditor: 200 };

  test('deleting an application on the Data screen removes its files with it, and they stay board files', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    await report(app.token, app.milestones[0].id, { files: [{ data: PDF, name: 'survey.pdf', type: 'application/pdf' }, { data: PNG, name: 'tank.png', type: 'image/png' }] });
    const proposal = (await db('application_files').where({ application_id: app.applicationId }).first('media_id')).media_id;
    const reportFiles = await db('progress_report_files as f')
      .join('progress_reports as r', 'r.id', 'f.progress_report_id')
      .where('r.milestone_id', app.milestones[0].id)
      .pluck('f.media_id');
    assert.equal(reportFiles.length, 2);
    // A library PDF an admin linked to the application by hand on the Data screen.
    const libraryPdf = Buffer.from(`%PDF-1.4\n% library ${seq}\n%%EOF\n`);
    const [{ id: library }] = await db('media')
      .insert({ kind: 'document', mime_type: 'application/pdf', byte_size: libraryPdf.length, sha256: createHash('sha256').update(libraryPdf).digest('hex'), review_status: 'approved', caption: `library-${seq}.pdf` })
      .returning('id');
    await db('media_blobs').insert({ media_id: library, data: libraryPdf });
    await db('application_files').insert({ application_id: app.applicationId, media_id: library });
    const who = { admin: await staff(['admin']), editor: await staff(['admin']), viewer: await staff(['viewer']) }; // editor: the board's staff, admins since R23

    const res = await request.delete(`/api/admin/data/applications/${app.applicationId}`).set('Cookie', who.admin.cookie).set('X-CSRF-Token', who.admin.csrf).expect(200);
    assert.equal(res.body.soft, false);
    assert.match(res.body.message, /3 files were removed with it/);
    assert.equal(await db('applications').where({ id: app.applicationId }).first('id'), undefined);
    assert.equal((await db('application_files').where({ media_id: proposal })).length, 0, 'the link rows went with it');
    // The library file was only linked: it stays, and is an ordinary library file again.
    assert.equal((await db('media').where({ id: library }).first('deleted_at')).deleted_at, null);
    await request.get(`/api/admin/media/${library}`).set('Cookie', who.viewer.cookie).expect(200);

    for (const id of [proposal, ...reportFiles]) {
      assert.ok((await db('media').where({ id }).first('deleted_at')).deleted_at, 'soft-deleted, kept for the record');
      assert.ok(await db('audit_log').where({ action: 'media.delete', entity_type: 'media', entity_id: id }).first('id'), 'and the removal audited');
      assert.deepEqual(await reachable(id, who), PRIVATE, id);
    }
  });

  test('a board file whose link row is gone (deleted by hand) is still a board file', async () => {
    const problem = await makeProblem();
    const app = await makeApplication(problem);
    const proposal = (await db('application_files').where({ application_id: app.applicationId }).first('media_id')).media_id;
    await db('application_files').where({ application_id: app.applicationId }).del();
    const who = { admin: await staff(['admin']), editor: await staff(['admin']), viewer: await staff(['viewer']) }; // editor: the board's staff, admins since R23
    assert.deepEqual(await reachable(proposal, who), PRIVATE);
    // ...and can't be chosen for an Accountability document by its id either.
    const media = await import('../../src/services/media.js');
    const { id: adminId } = await signedInCookie(['admin']);
    await assert.rejects(
      media.createDocument({ title: 'Annual report', category: 'annual_report', mediaId: proposal }, { user: { id: adminId, roles: ['admin'] } }),
      (err) => err.status === 422 && err.code === 'media_not_found',
    );
  });

  test('a report photo typed in by its id is refused as a website picture', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    await report(app.token, app.milestones[0].id, { files: [{ data: PNG, name: 'tank.png', type: 'image/png' }] });
    const [photo] = await db('progress_report_files as f')
      .join('progress_reports as r', 'r.id', 'f.progress_report_id')
      .where('r.milestone_id', app.milestones[0].id)
      .pluck('f.media_id');
    assert.ok(photo, 'the report stored its photo');
    const { id: adminId } = await signedInCookie(['admin']);
    const user = { id: adminId, roles: ['admin'] };

    // The pickers never offer it; these are the ids an editor or admin could type by hand.
    const { saveBlock } = await import('../../src/services/approvals-website.js');
    await assert.rejects(saveBlock('home.hero.image', { mediaId: photo, altText: 'A tank' }, { user }), (err) => err.status === 422 && err.code === 'media_not_found');
  });
});

// The public board page lists only problems open for applications now, hides example
// problems when the site's example switch is off, and shows funded teams only once staff
// publish them.
describe('the board page (§6.3)', () => {
  test('lists problems taking applications, with pillar, skills, funding, closing date and Apply', async () => {
    const open = await makeProblem({ title: 'Board test: open problem' });
    await makeProblem({ title: 'Board test: closed problem', status: 'closed' });
    await makeProblem({ title: 'Board test: future problem', applications_open_at: db.raw("now() + interval '2 days'"), applications_close_at: db.raw("now() + interval '9 days'") });
    await makeProblem({ title: 'Board test: draft problem', status: 'draft' });
    const res = await request.get(BOARD).expect(200);
    assert.match(res.text, /Board test: open problem/);
    assert.ok(!/Board test: (closed|future|draft) problem/.test(res.text));
    assert.match(res.text, new RegExp(`data-cms-source="open_problem:${open.id}"`));
    assert.match(res.text, /Funding available: US\$2,500/);
    assert.match(res.text, /data-cms-key="universities\.problems\.closes"[^>]*>Applications close [A-Z][a-z]{2} \d{1,2}, \d{4}</);
    assert.ok(res.text.includes(`href="${portal.APPLY_PATH}/${open.slug}"`));
    assert.doesNotMatch(res.text, /id="inquiry-form"/, 'no partnership form on the board (user request, 2026-12-01)');
  });

  test('example problems are hidden while show_example_data is off', async () => {
    await makeProblem({ title: 'Board test: example problem', is_example: true });
    assert.match((await request.get(BOARD).expect(200)).text, /Board test: example problem/);
    await setShowExamples(false);
    try {
      assert.ok(!(await request.get(BOARD).expect(200)).text.includes('Board test: example problem'));
    } finally {
      await setShowExamples(true);
    }
  });

  test('funded teams appear only when published, with their milestone progress', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    const team = (await db('applications').where({ id: app.applicationId }).first('team_name')).team_name;
    assert.ok(!(await request.get(BOARD).expect(200)).text.includes(team));
    await db('applications').where({ id: app.applicationId }).update({ is_published: true });
    await db('milestones').where({ id: app.milestones[0].id }).update({ status: 'approved' });
    const res = await request.get(BOARD).expect(200);
    assert.match(res.text, new RegExp(`data-cms-source="application:${app.applicationId}"`));
    assert.ok(res.text.includes(team));
    assert.match(res.text, /Milestones complete: 1 of 2/);
    assert.match(res.text, /<progress max="2" value="1"/);
    assert.ok(!res.text.includes('Amount: US$'), 'no amounts on the public page');
  });
});

// §8.1: every visible word on a public page is CMS text (data-cms-key) or a record's own
// text (data-cms-source). The shared content-coverage test can't reach these states (it
// has no working portal link), so they are checked here with unmarkedWords().
describe('every word is the owner’s (§8.1)', () => {
  test('the private page with milestones, a reviewed report and a sent-back form; the link page; the form with messages', async () => {
    const problem = await makeProblem();
    const app = await fundedApplication(problem);
    await report(app.token, app.milestones[0].id, { files: [{ data: PDF, name: 'first.pdf', type: 'application/pdf' }] });
    await requestChanges(app.milestones[0].id, 'Please add photos.\nAnd a date.');
    // Sent back for fixing on the milestone whose form is open again; the planned one
    // shows its "opens 14 days before" note.
    const { visitor: v } = await report(app.token, app.milestones[0].id, { body: '', files: [{ data: JPEG_EXIF, name: 'gps.jpg', type: 'image/jpeg' }] });
    const portalPage = await v.a.get(portal.portalPath(app.token)).expect(200);
    assert.match(portalPage.text, /data-cms-key="universities\.portal\.report\.errors\.summary"/, 'the sent-back report really rendered');
    assert.match(portalPage.text, /Please add photos\./);
    assert.match(portalPage.text, /data-cms-key="universities\.portal\.report\.opens_note"/);
    assert.deepEqual(unmarkedWords(portalPage.text), [], 'private page');

    const bad = await newLink(app.token, 'nope');
    const linkPage = await bad.visitor.a.get(portal.portalPath('A'.repeat(43))).expect(410);
    assert.deepEqual(unmarkedWords(linkPage.text), [], 'link page');

    const fresh = await request.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200);
    assert.deepEqual(unmarkedWords(fresh.text), [], 'application form');
    const { visitor: w } = await apply(problem, { name: '', consent: undefined }, { file: null });
    const sentBack = await w.a.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200);
    assert.match(sentBack.text, /data-cms-key="universities\.apply\.errors\.summary"/);
    assert.deepEqual(unmarkedWords(sentBack.text), [], 'application form sent back');

    await db('applications').where({ id: app.applicationId }).update({ is_published: true });
    const board = await request.get(BOARD).expect(200);
    assert.match(board.text, /id="funded-teams"/);
    assert.deepEqual(unmarkedWords(board.text), [], 'board page');
  });
});

// ---------------------------------------------------------------------------------
// Submissions of finished work (team request, 2026-12-01): a problem with no funding
// takes the team's work (a description, and a link, a PDF or both) instead of an
// application for money.

describe('submissions of finished work (problems with no funding)', () => {
  /** The answers a submission sends: no team size, amount or dates; a link instead. */
  const submission = (over = {}) => ({ team_size: undefined, requested_amount: undefined, proposed_start: undefined, proposed_end: undefined, work_link: 'https://drive.example.org/our-water-log', ...over });

  test('a problem with no funding asks for the work, not for money', async () => {
    const problem = await makeProblem({ funding_available_usd: null });
    const page = parse((await request.get(`${portal.APPLY_PATH}/${problem.slug}`).expect(200)).text);
    assert.ok(page.querySelector('[data-cms-key="universities.apply.submission_form_heading"]'));
    assert.ok(page.querySelector('[data-cms-key="universities.problems.no_funding"]'));
    for (const name of ['team_size', 'requested_amount', 'proposed_start', 'proposed_end']) assert.equal(page.querySelector(`[name="${name}"]`), null, `${name} not asked`);
    assert.ok(page.querySelector('input[name="work_link"]'));
    assert.equal(page.querySelector('input[name="proposal"]').hasAttribute('required'), false, 'the PDF is optional');
    assert.equal(JSON.parse(page.querySelector('#apply-config').text).submission, true);

    const board = parse((await request.get(BOARD).expect(200)).text);
    const card = board.querySelector(`[data-cms-source="open_problem:${problem.id}"]`);
    assert.equal(card.querySelector('.button').getAttribute('data-cms-key'), 'universities.problems.submit');
    // Funding of 0 is no funding too; a funded problem still takes applications.
    const zero = await makeProblem({ funding_available_usd: 0 });
    assert.ok(parse((await request.get(`${portal.APPLY_PATH}/${zero.slug}`).expect(200)).text).querySelector('input[name="work_link"]'));
    const funded = await makeProblem();
    assert.equal(parse((await request.get(`${portal.APPLY_PATH}/${funded.slug}`).expect(200)).text).querySelector('input[name="work_link"]'), null);
  });

  test('a submission with a link is stored as one, in the CRM too, and its own email goes out', async () => {
    const problem = await makeProblem({ funding_available_usd: null });
    const { res, sent, visitor: v } = await apply(problem, submission(), { file: null });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, BOARD);
    assert.match((await v.a.get(BOARD).expect(200)).text, /data-cms-key="universities\.apply\.submission_success"/);

    const [app] = await applicationsFor(sent.email);
    assert.equal(app.kind, 'submission');
    assert.equal(app.work_link, 'https://drive.example.org/our-water-log');
    assert.deepEqual([app.team_size, app.requested_amount_usd, app.proposed_start, app.proposed_end], [null, null, null, null]);
    assert.equal((await db('application_files').where({ application_id: app.id })).length, 0);
    const note = await db('crm_notes').where({ record_id: app.record_id }).orderBy('id', 'desc').first();
    assert.match(note.body, /submitted the team .* work on the open problem/);
    assert.equal(note.board_only, true, 'R55: the submission line is flagged board_only');

    const mail = sentTo(sent.email).at(-1);
    assert.match(mail.Content.Simple.Subject.Data, /^We received your project: /);
    assert.ok(tokenIn(mail.Content.Simple.Body.Text.Data), 'with the private link');
  });

  test('a submission with only a PDF is kept privately like a proposal', async () => {
    const problem = await makeProblem({ funding_available_usd: null });
    const { res, sent } = await apply(problem, submission({ work_link: '' }));
    assert.equal(res.headers.location, BOARD);
    const [app] = await applicationsFor(sent.email);
    assert.equal(app.work_link, null);
    const [file] = await db('application_files as f').join('media as m', 'm.id', 'f.media_id').where('f.application_id', app.id).select('m.*');
    assert.deepEqual([file.kind, file.keep_internal], ['document', true]);
    await request.get(`/media/${file.id}`).expect(404);
  });

  test('a submission needs a link or a PDF, and a link must be a web address', async () => {
    const problem = await makeProblem({ funding_available_usd: null });
    const here = `${portal.APPLY_PATH}/${problem.slug}`;
    const none = await apply(problem, submission({ work_link: '' }), { file: null });
    assert.equal(none.res.headers.location, `${here}#apply-errors`);
    let page = parse((await none.visitor.a.get(here).expect(200)).text);
    assert.ok(page.querySelector('#app-work-error[data-cms-key="universities.apply.errors.work"]'));

    const bad = await apply(problem, submission({ work_link: 'our drive folder' }), { file: null });
    page = parse((await bad.visitor.a.get(here).expect(200)).text);
    assert.ok(page.querySelector('#app-work_link-error[data-cms-key="universities.apply.errors.work_link"]'));
    assert.equal((await applicationsFor(none.sent.email)).length + (await applicationsFor(bad.sent.email)).length, 0);
  });

  test('funding answers sent anyway are not stored, and a problem that gains funding mid-way is checked again', async () => {
    const problem = await makeProblem({ funding_available_usd: null });
    const { sent } = await apply(problem, submission({ team_size: '9', requested_amount: '5000', proposed_start: '2027-01-01', proposed_end: '2027-02-01' }), { file: null });
    const [app] = await applicationsFor(sent.email);
    assert.deepEqual([app.team_size, app.requested_amount_usd, app.proposed_start], [null, null, null]);

    // The service refuses a submission for a problem that now has funding.
    const funded = await makeProblem();
    await assert.rejects(
      portal.submitApplication(
        { problemId: funded.id, kind: 'submission', name: 'N', email: uniqueEmail(), teamName: 'T', university: 'U', program: 'P', proposalSummary: 'Work.', workLink: 'https://example.org/x', countryCode: 'NZ', consent: true, sourcePage: '/x' },
        {},
      ),
      (e) => e.code === 'problem_changed',
    );
  });

  test('staff see a submission as one on the board', async () => {
    const problem = await makeProblem({ funding_available_usd: null });
    const { sent } = await apply(problem, submission(), { file: null });
    const [app] = await applicationsFor(sent.email);
    const { cookie } = await signedInCookie(['admin']);
    const page = parse((await request.get(`/admin/board/applications/${app.id}`).set('Cookie', cookie).expect(200)).text);
    assert.equal(page.querySelector('[data-work-link]').getAttribute('href'), 'https://drive.example.org/our-water-log');
    assert.match(page.querySelector('#proposal-title').text, /What they made/);
    assert.doesNotMatch(page.querySelector('#team').text, /Requested/);
    // R28: the problem's own page lists its applications (the Applications list is gone).
    const list = parse((await request.get(`/admin/board/problems/${problem.id}`).set('Cookie', cookie).expect(200)).text);
    assert.match(list.querySelector(`#applications [data-application-id="${app.id}"]`).text, /Finished work/);
  });
});
