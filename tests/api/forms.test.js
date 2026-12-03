// The shared inquiry form (§6.3) and the CRM intake behind it (§9.4), §21.1 #9 and #11:
//   - the form renders every field of the §6.3 table, all shown without JavaScript,
//     with errors tied to their fields and answers kept after a failed check;
//   - conditional required fields and the consent box are enforced by the server;
//   - spam controls (§15): honeypot, signed render time 3 s–24 h, at most 3 links, an
//     identical message within 10 minutes; suspected spam is stored, flagged, not emailed;
//   - rate limits: 20 per hour per IP (FORM_POSTS_PER_HOUR, call 26; it was 5), 3 per
//     hour per email, counting accepted posts only;
//   - intake: one contact and record per email (any of a contact's addresses), a known
//     organization under a new email left as a separate contact (no automatic
//     duplicate detection, brief 2.5), the team inbox notification (owners are
//     retired), the auto-reply and its switch.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data) and the real app. before() makes an admin (for saving settings) and three
// projects: one published, one draft and one example, so the project list on the form
// can be checked for what it offers. Visitors are cookie-keeping supertest agents that
// take a CSRF token from the sign-in page. Rate limits are reset before every test, and
// email is only logged (the one SES test uses a stand-in client), so nothing is sent.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, csrfFrom } from '../helpers/auth.js';

const { app, agent, db } = await createTestApp();
const { signRenderTime, checkRenderTime, countLinks, spamCheck, SPAM_RULES } = await import('../../src/services/spam.js');
const { receiveInquiry, greetingName, clearInquiryLookups, INQUIRY_FIELD_RULES } = await import('../../src/services/crm.js');
const emailService = await import('../../src/services/email.js');
const { inquiryFormLocals } = await import('../../src/routes/site/inquiries.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { helpersFor } = await import('../../src/services/cms.js');
const { setSettings, clearSettingsCache } = await import('../../src/services/settings.js');

// seq keeps every email and organization unique; rangeId is the first giving range,
// used as a funder's default answer; project holds the three projects made in before().
const HOUR = 60 * 60 * 1000;
let seq = 0;
let settingsAdmin;
let rangeId;
const project = {};

before(async () => {
  settingsAdmin = await createUser({ roles: ['admin'], displayName: 'Settings admin' });
  [{ id: rangeId }] = await db('giving_ranges').orderBy('sort_order').limit(1).select('id');
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').where({ key: 'water' }).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const base = { project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Test area', start_date: '2026-01-05' };
  [project.published] = await db('projects').insert({ ...base, slug: 'forms-test-tank', name: 'Forms test tank', is_published: true }).returning(['id', 'slug', 'name']);
  [project.draft] = await db('projects').insert({ ...base, slug: 'forms-test-draft', name: 'Not public yet', is_published: false }).returning(['id', 'slug']);
  [project.example] = await db('projects')
    .insert({ ...base, slug: 'forms-test-sample', name: 'Sample canoe library', is_published: true, is_example: true })
    .returning(['id', 'slug', 'name']);
});

after(() => emailService.setEmailTransportForTests());

beforeEach(async () => {
  await resetRateLimits();
});

// ---------------------------------------------------------------------------------
// Helpers

/**
 * A visitor and their form token (the sign-in page renders one for anyone). Opening the
 * page stores no session (the token is a visitor cookie, middleware/csrf.js); `sid` is
 * filled in by send() once a POST starts one, e.g. to keep a sent-back form's answers.
 */
async function visitor() {
  const a = agent();
  const page = await a.get('/login').expect(200);
  return { a, csrf: csrfFrom(page.text), sid: sidOf(page) };
}

// The session id from a srca.sid Set-Cookie header. The cookie value is "s:<sid>.<sig>"
// (express-session's signed form), so the id sits between the "s:" prefix and the last
// dot. Tests use it to read what the server kept in the session table.
function sidOf(res) {
  const cookie = (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('srca.sid='));
  if (!cookie) return null;
  const value = decodeURIComponent(cookie.split(';')[0].slice('srca.sid='.length));
  return value.slice(2, value.lastIndexOf('.'));
}

const uniqueEmail = (label) => `${label}-${process.pid}-${++seq}@example.org`;

/** A complete, valid funder inquiry; override or drop (undefined) any field. */
function answers(over = {}) {
  seq += 1;
  return {
    type: 'funder',
    name: 'Ana Tester',
    email: uniqueEmail('funder'),
    phone: '+1 (801) 555-0100',
    organization: `Test Foundation ${seq}`,
    role: 'Program officer',
    country: 'US',
    state: 'UT',
    pillars: ['education', 'jobs'],
    support: ['funding'],
    giving_range: String(rangeId),
    message: `We would like to talk about funding (${seq}).`,
    newsletter: '1',
    consent: '1',
    source_page: '/get-involved/universities',
    form_ts: signRenderTime(Date.now() - 5000),
    website: '',
    ...over,
  };
}

// URL-encode form fields as a browser would, repeating a key for each ticked box and
// leaving out undefined fields (so a test can drop an answer with { field: undefined }).
function encode(fields) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
  }
  return params.toString();
}

/**
 * POST the form as a browser would. Every test starts from fresh rate-limit counts, so
 * tests that send many forms aren't stopped by the limits; the rate-limit tests pass
 * keepLimits to count across sends.
 */
async function send(over = {}, who, { keepLimits = false } = {}) {
  if (!keepLimits) await resetRateLimits();
  const v = who ?? (await visitor());
  const sent = answers(over);
  const res = await v.a.post('/inquiries').type('form').send(encode({ _csrf: v.csrf, ...sent }));
  v.sid ??= sidOf(res);
  return { res, visitor: v, sent };
}

// Inquiries stored under a contact's email (matched as the server stores it: trimmed,
// lower case).
const inquiriesFor = (email) =>
  db('inquiries as i').join('crm_contacts as c', 'c.id', 'i.contact_id').where('c.email', email.trim().toLowerCase()).orderBy('i.id').select('i.*');

/** The answers and messages the server kept in the session for the page to show. */
async function keptForm(sid) {
  const row = await db('session').where({ sid }).first('sess');
  const sess = typeof row?.sess === 'string' ? JSON.parse(row.sess) : row?.sess;
  return sess?.inquiryForm ?? null;
}

// What the email log holds for an inquiry: which templates went to whom, with what
// status. Tests read the log rather than a mailbox because nothing is sent in tests.
async function emailsFor(inquiryId) {
  return db('email_log').where({ related_type: 'inquiry', related_id: String(inquiryId) }).orderBy('id').select('template_key', 'to_email', 'status');
}

// ---------------------------------------------------------------------------------

// The partial is rendered directly (app.render) as well as through real pages, so the
// field list can be checked for every preset (?project=, ?type=, a donor) without
// posting anything. §6.3 asks that the form works with JavaScript off, so nothing may
// depend on the browser script to show.
describe('the form on the page (§6.3)', () => {
  /** Render the partial the way a page does, from a fake request. */
  async function renderForm(reqLike, locals = {}) {
    const inquiryForm = await inquiryFormLocals({ path: '/contact', query: {}, session: {}, ...reqLike });
    const html = await new Promise((resolve, reject) =>
      app.render('partials/public/inquiry-form', { cms: helpersFor(null), csrfToken: 'test-token', inquiryForm, ...locals }, (err, out) => (err ? reject(err) : resolve(out))),
    );
    return parse(html);
  }

  test('every field of the §6.3 table is there, and every conditional field is shown without JavaScript', async () => {
    const doc = await renderForm({ query: { project: project.published.slug } }, { inquiryType: 'donor' });
    const form = doc.querySelector('form#inquiry-form');
    assert.equal(form.getAttribute('method'), 'post');
    assert.equal(form.getAttribute('action'), '/inquiries');

    const radios = form.querySelectorAll('input[type=radio][name=type]');
    // No "Other" (team request, 2026-12-01): everyone picks the kind that describes them.
    assert.deepEqual(radios.map((r) => r.getAttribute('value')), ['donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor']);
    assert.ok(form.querySelector('#inq-type-donor').hasAttribute('checked'), 'the page preset is chosen');
    const summary = form.querySelector('.inquiry-type__summary').text.replace(/\s+/g, ' ').trim();
    assert.match(summary, /^I'm getting in touch as: Individual donor · Change$/);

    for (const name of ['name', 'email', 'phone', 'organization', 'role', 'university', 'program', 'message']) {
      assert.ok(form.querySelector(`[name=${name}]`), `${name} field`);
      assert.ok(form.querySelector(`label[for=inq-${name}]`), `${name} has a label`);
    }
    assert.equal(form.querySelectorAll('#inq-country option').length, 250, 'every ISO country plus the prompt');
    assert.equal(form.querySelectorAll('#inq-state option').length, 52, '50 states, DC and the prompt');
    assert.equal(form.querySelectorAll('input[name=pillars]').length, 3);
    assert.equal(form.querySelectorAll('input[name=support]').length, 5);
    assert.equal(form.querySelectorAll('#inq-giving_range option').length, 7);
    assert.ok(form.querySelector('input[type=checkbox][name=newsletter]'));
    const consent = form.querySelector('input[type=checkbox][name=consent]');
    assert.ok(consent.hasAttribute('required'), 'consent is required');
    assert.equal(form.querySelector('[data-cms-key="forms.inquiry.privacy_link"]').getAttribute('href'), '/privacy');
    assert.equal(form.querySelector('input[name=source_page]').getAttribute('value'), '/contact');
    assert.equal(form.querySelector('input[name=_csrf]').getAttribute('value'), 'test-token');
    assert.equal(checkRenderTime(form.querySelector('input[name=form_ts]').getAttribute('value'), Date.now() + 5000), null, 'a valid signed time stamp');
    const honeypot = form.querySelector('input[name=website]');
    assert.equal(honeypot.getAttribute('tabindex'), '-1');
    assert.equal(honeypot.closest('[aria-hidden=true]')?.classList.contains('sr-only'), true, 'hidden from sight and screen readers');
    // "Help with this project" (?project=) picks the project in the form's project list.
    const chosen = form.querySelector('#inq-project option[selected]');
    assert.equal(chosen.getAttribute('value'), project.published.slug);
    assert.equal(chosen.text, 'Forms test tank', 'a real project has no "Example" mark');
    assert.equal(chosen.getAttribute('data-cms-source'), `project:${project.published.id}`);
    assert.equal(form.querySelector('#inq-project option').getAttribute('data-cms-key'), 'forms.inquiry.project_none', 'the first choice is "no particular project"');

    // Without JavaScript nothing is hidden (§6.3); only the "(required)" markers follow the preset.
    for (const el of form.querySelectorAll('[data-show-for], [data-show-when-country]')) {
      assert.equal(el.hasAttribute('hidden'), false, 'conditional fields are rendered visible');
    }
    const orgMarker = form.querySelector('label[for=inq-organization] [data-required-marker]');
    assert.ok(orgMarker.hasAttribute('hidden'), 'organization is optional for donors');
    assert.ok(!form.querySelector('label[for=inq-giving_range] [data-required-marker]').hasAttribute('hidden'), 'giving range is required for donors');

    // The browser script gets the server's own rules.
    const config = JSON.parse(doc.querySelector('#inquiry-form-config').text);
    assert.deepEqual(config.rules, JSON.parse(JSON.stringify(INQUIRY_FIELD_RULES)));
    assert.ok(config.messages.consent.text);
  });

  test('every visible word is CMS text or marked data, and nothing breaks the CSP (§8.1, §15)', async () => {
    const doc = await renderForm({}, {});
    const unmarked = [];
    const walk = (node, marked) => {
      if (node.nodeType === 3) {
        if (!marked && node.text.trim()) unmarked.push(node.text.trim());
        return;
      }
      if (node.rawTagName?.toLowerCase() === 'script') return;
      const here = marked || (node.attributes && ('data-cms-key' in node.attributes || 'data-cms-source' in node.attributes));
      for (const child of node.childNodes) walk(child, here);
    };
    walk(doc, false);
    assert.deepEqual(unmarked, []);
    for (const el of doc.querySelectorAll('*')) {
      assert.equal(el.hasAttribute('style'), false, 'no style attribute');
      assert.ok(!Object.keys(el.attributes).some((a) => a.toLowerCase().startsWith('on')), 'no inline handler');
      if (el.rawTagName === 'script') assert.ok(el.getAttribute('src') || el.getAttribute('type') === 'application/json', 'no inline script');
    }
    // ?type= presets the form when the page doesn't (Get involved → "Volunteer or mentor").
    const viaQuery = await renderForm({ query: { type: 'volunteer_mentor' } });
    assert.ok(viaQuery.querySelector('#inq-type-volunteer_mentor').hasAttribute('checked'));
    const unknown = await renderForm({ query: { type: 'hacker', project: project.draft.slug } });
    assert.ok(unknown.querySelector('#inq-type-donor').hasAttribute('checked'), 'the default is Donor');
    assert.equal(unknown.querySelector('#inq-type-other'), null, 'no "Other"');
    assert.equal(unknown.querySelector('#inq-project option[selected]'), null, 'an unpublished project is never chosen');
    assert.equal(unknown.querySelector(`#inq-project option[value="${project.draft.slug}"]`), null, 'nor offered');
  });

  test('answers sent back keep their values, and each message is tied to its field', async () => {
    const session = {
      inquiryForm: {
        path: '/contact',
        at: Date.now(),
        values: { type: 'nonprofit', name: 'Kept <Name>', email: 'kept@example.org', message: 'Kept message', pillars: ['jobs'], country: 'US', newsletter: true },
        errors: { organization: 'organization', state: 'state', consent: 'consent' },
      },
    };
    const doc = await renderForm({ session });
    assert.equal(session.inquiryForm, undefined, 'shown once, then forgotten');
    assert.ok(doc.querySelector('#inq-type-nonprofit').hasAttribute('checked'), "the visitor's own choice wins over the default");
    assert.equal(doc.querySelector('#inq-name').getAttribute('value'), 'Kept <Name>');
    assert.match(doc.toString(), /value="Kept &lt;Name&gt;"/, 'escaped');
    assert.equal(doc.querySelector('#inq-message').text, 'Kept message');
    assert.ok(doc.querySelector('#inq-pillars-jobs').hasAttribute('checked'));
    assert.ok(doc.querySelector('#inq-country option[value=US]').hasAttribute('selected'));

    const summary = doc.querySelector('#inquiry-errors');
    assert.equal(summary.hasAttribute('hidden'), false);
    assert.equal(summary.getAttribute('tabindex'), '-1', 'the script moves focus here');
    assert.deepEqual(summary.querySelectorAll('a').map((a) => a.getAttribute('href')), ['#inq-organization', '#inq-state', '#inq-consent']);
    const org = doc.querySelector('#inq-organization');
    assert.equal(org.getAttribute('aria-invalid'), 'true');
    assert.deepEqual(org.getAttribute('aria-describedby').split(' '), ['inq-organization-help', 'inq-organization-error']);
    assert.equal(doc.querySelector('#inq-organization-error').getAttribute('data-cms-key'), 'forms.inquiry.errors.organization');
    assert.equal(doc.querySelector('#inq-name').hasAttribute('aria-invalid'), false);

    // Another page's leftovers stay put for that page.
    const elsewhere = { inquiryForm: { ...session, path: '/get-involved/donate', values: {}, errors: { name: 'name' }, at: Date.now() } };
    const other = await renderForm({ session: elsewhere });
    assert.ok(other.querySelector('#inquiry-errors').hasAttribute('hidden'));
    assert.ok(elsewhere.inquiryForm, 'not consumed by another page');
  });

  test('a sample project is marked "Example" in the project list (§2.3)', async () => {
    const doc = await renderForm({ query: { project: project.example.slug } });
    const option = doc.querySelector('#inq-project option[selected]');
    assert.equal(option.getAttribute('value'), project.example.slug);
    assert.equal(option.text, 'Sample canoe library');
    assert.equal(option.parentNode.rawTagName, 'optgroup', 'sample projects are grouped');
    assert.equal(option.parentNode.getAttribute('label'), 'Example', 'under the one editable "Example" wording');

    // With example data hidden the sample project is not offered at all.
    await setSettings({ show_example_data: false }, settingsAdmin);
    try {
      const hidden = await renderForm({ query: { project: project.example.slug } });
      assert.equal(hidden.querySelector(`#inq-project option[value="${project.example.slug}"]`), null);
      assert.equal(hidden.querySelector('#inq-project option[selected]'), null);
    } finally {
      await setSettings({ show_example_data: true }, settingsAdmin);
    }
  });

  test('only the six §5.2 kinds other than "Other" are offered, even after another is added on the Data screen', async () => {
    const [press] = await db('inquiry_types').insert({ key: 'press', label: 'Journalist or media', sort_order: 99 }).returning('id');
    clearInquiryLookups();
    try {
      const doc = await renderForm({});
      assert.equal(doc.querySelector('#inq-type-press'), null, 'a kind the server would refuse is never offered');
      assert.equal(doc.querySelectorAll('input[name=type]').length, 6);
      assert.equal(doc.querySelector('#inq-type-other'), null, '"Other" stays a CRM relationship type only');
      const config = JSON.parse(doc.querySelector('#inquiry-form-config').text);
      assert.equal(config.types.press, undefined);
    } finally {
      await db('inquiry_types').where({ id: press.id }).del();
      clearInquiryLookups();
    }
  });
});

// The happy path: a valid post is stored, the visitor sees the editable thank-you, and
// the right emails are logged. Also that a cross-site post is refused (CSRF) and the
// redirect after a post can never point off the site (open redirect).
describe('sending the form (§6.3, §9.4)', () => {
  test('a valid inquiry is stored with its answers, then redirects back with the editable thank-you', async () => {
    const { res, visitor: v, sent } = await send({ email: '  Ana.Valid@Example.org ', project: project.published.slug });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/get-involved/universities');

    const [inquiry] = await inquiriesFor('ana.valid@example.org');
    assert.ok(inquiry, 'stored under the normalized email');
    assert.equal(inquiry.organization_and_role, `${sent.organization}, Program officer`);
    assert.equal(inquiry.country_code, 'US');
    assert.equal(inquiry.region, 'UT');
    assert.equal(inquiry.giving_range_id, rangeId);
    assert.equal(inquiry.consent_to_contact, true);
    assert.equal(inquiry.newsletter_opt_in, true);
    assert.equal(inquiry.source_page, '/get-involved/universities');
    assert.equal(inquiry.project_id, project.published.id);
    assert.equal(inquiry.is_spam, false);
    assert.match(inquiry.ip_hash, /^[0-9a-f]{64}$/, 'a salted hash, never the address (§15)');
    assert.ok(!inquiry.ip_hash.includes('127.0.0.1'));
    const pillars = await db('inquiry_pillars as ip').join('pillars as p', 'p.id', 'ip.pillar_id').where('ip.inquiry_id', inquiry.id).pluck('p.key');
    assert.deepEqual(pillars.sort(), ['education', 'jobs']);
    const support = await db('inquiry_support_types as s').join('support_types as t', 't.id', 's.support_type_id').where('s.inquiry_id', inquiry.id).pluck('t.key');
    assert.deepEqual(support, ['funding']);

    const record = await db('crm_records').where({ id: inquiry.record_id }).first();
    assert.equal(record.status, 'new');
    assert.equal(record.record_kind, 'organization');
    assert.equal(record.display_name, sent.organization);
    assert.equal(record.relationship_type, 'funder');
    const contact = await db('crm_contacts').where({ id: inquiry.contact_id }).first();
    assert.equal(contact.is_primary, true);
    assert.equal(contact.role_title, 'Program officer');
    assert.equal(contact.newsletter_opt_in, true);

    // The flash shows once on the next page (§6.3 "friendly, editable success message").
    const next = await v.a.get('/get-involved/universities').expect(200);
    assert.match(next.text, /Thank you\. Your message has been sent/);
  });

  test('Contact sends a plain message: filed as "Other", and nothing about money, areas or organization is kept', async () => {
    const email = uniqueEmail('contact');
    // Everything the other modes ask is posted too, as a crafted post could; Contact keeps none of it.
    const { res } = await send({ form_mode: 'contact', type: 'funder', email, source_page: '/contact', project: project.published.slug });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/contact');
    const [inquiry] = await inquiriesFor(email);
    assert.ok(inquiry, 'stored');
    const type = await db('inquiry_types').where({ id: inquiry.inquiry_type_id }).first('key');
    assert.equal(type.key, 'other');
    assert.equal(inquiry.giving_range_id, null);
    assert.equal(inquiry.organization_and_role, null);
    assert.equal(inquiry.newsletter_opt_in, false);
    assert.equal(inquiry.project_id, null);
    assert.equal(inquiry.country_code, 'US');
    assert.equal(await db('inquiry_pillars').where({ inquiry_id: inquiry.id }).count('* as n').first().then((r) => Number(r.n)), 0);
    assert.equal(await db('inquiry_support_types').where({ inquiry_id: inquiry.id }).count('* as n').first().then((r) => Number(r.n)), 0);
    const record = await db('crm_records').where({ id: inquiry.record_id }).first();
    assert.equal(record.relationship_type, 'other');
    assert.equal(record.record_kind, 'individual');

    // Only name, email, country, message and consent are needed.
    const minimal = uniqueEmail('contact-min');
    const ok = await send({ form_mode: 'contact', type: '', email: minimal, phone: '', organization: '', role: '', state: '', country: 'SB', pillars: [], support: [], giving_range: '', newsletter: '', source_page: '/contact' });
    assert.equal(ok.res.headers.location, '/contact');
    assert.equal((await inquiriesFor(minimal)).length, 1);
  });

  test('the auto-reply goes to the visitor and the notification to staff, with minimal data (§13, §15)', async () => {
    const email = uniqueEmail('mail');
    await send({ email, name: 'Mail Person', message: 'A private message that must stay out of email.' });
    const [inquiry] = await inquiriesFor(email);
    assert.ok(inquiry.auto_reply_sent_at, 'auto_reply_sent_at is set');
    const sent = await emailsFor(inquiry.id);
    assert.deepEqual(
      sent.filter((e) => e.template_key === 'inquiry_auto_reply').map((e) => e.to_email),
      [email],
    );
    const notes = sent.filter((e) => e.template_key === 'inquiry_notification');
    assert.ok(notes.some((e) => e.to_email === settingsAdmin.email), 'no owner and no notification address: every admin hears');
    assert.ok(sent.every((e) => e.status === 'logged'));
    const subjects = await db('email_log').where({ related_type: 'inquiry', related_id: String(inquiry.id) }).pluck('subject');
    assert.ok(subjects.every((s) => !s.includes('private message')));
  });

  test('the new-inquiry email goes to the team inbox (owners are retired), and links to the message', async () => {
    const owner = await createUser({ roles: ['editor'], displayName: 'Business owner person' });
    await db('inquiry_types').where({ key: 'business' }).update({ default_owner_id: owner.id });
    await setSettings({ notification_email: 'office@example.org' }, settingsAdmin);
    try {
      const email = uniqueEmail('biz');
      await send({ type: 'business', email, giving_range: undefined });
      const [inquiry] = await inquiriesFor(email);
      const record = await db('crm_records').where({ id: inquiry.record_id }).first();
      assert.equal(record.owner_id, null, 'no owner is assigned');
      const notified = (await emailsFor(inquiry.id)).filter((e) => e.template_key === 'inquiry_notification').map((e) => e.to_email);
      assert.ok(notified.includes('office@example.org'), 'the team inbox');
      assert.ok(!notified.includes(owner.email), 'not the type\'s old default owner (an editor who never chose it)');
    } finally {
      await db('inquiry_types').where({ key: 'business' }).update({ default_owner_id: null });
      await setSettings({ notification_email: null }, settingsAdmin);
    }
  });

  test('with the auto-reply switched off, only staff are emailed', async () => {
    await setSettings({ auto_reply_enabled: false }, settingsAdmin);
    try {
      const email = uniqueEmail('quiet');
      await send({ email });
      const [inquiry] = await inquiriesFor(email);
      assert.equal(inquiry.auto_reply_sent_at, null);
      const sent = await emailsFor(inquiry.id);
      assert.equal(sent.filter((e) => e.template_key === 'inquiry_auto_reply').length, 0);
      assert.ok(sent.some((e) => e.template_key === 'inquiry_notification'));
    } finally {
      await setSettings({ auto_reply_enabled: true }, settingsAdmin);
      clearSettingsCache();
    }
  });

  test('a cross-site post is refused, and the redirect never leaves the site', async () => {
    const v = await visitor();
    await v.a.post('/inquiries').type('form').send(encode(answers())).expect(403); // no token
    await v.a.post('/inquiries').set('Origin', 'https://evil.example').type('form').send(encode({ _csrf: v.csrf, ...answers() })).expect(403);
    for (const bad of ['//evil.example/x', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)']) {
      const { res } = await send({ source_page: bad });
      assert.equal(res.headers.location, '/contact', bad);
    }
  });
});

// Required fields depend on the kind of person writing (§6.3). The server is the judge,
// not the browser script, so each rule is checked with a crafted post; a failed post
// redirects back with the errors and answers kept in the session, and stores nothing.
describe('required fields (§6.3, §21.1 #11)', () => {
  async function expectSentBack(over, expectedErrors) {
    const email = over.email ?? uniqueEmail('invalid');
    const { res, visitor: v } = await send({ ...over, email });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `${over.source_page ?? '/get-involved/universities'}#inquiry-errors`);
    const kept = await keptForm(v.sid);
    assert.deepEqual(Object.keys(kept.errors), expectedErrors);
    assert.equal((await inquiriesFor(email)).length, 0, 'nothing stored');
    return kept;
  }

  test('consent is required', async () => {
    const kept = await expectSentBack({ consent: undefined }, ['consent']);
    assert.equal(kept.errors.consent, 'consent');
    assert.equal(kept.values.name, 'Ana Tester', 'answers are kept for the visitor');
  });

  test('the always-required fields', async () => {
    await expectSentBack(
      { type: undefined, name: '  ', email: 'not-an-email', country: undefined, pillars: undefined, support: undefined, message: ' ' },
      ['type', 'name', 'email', 'country', 'pillars', 'support', 'message'],
    );
    await expectSentBack({ phone: 'call me maybe', pillars: ['education', 'not-a-pillar'] }, ['phone', 'pillars']);
    await expectSentBack({ message: 'x'.repeat(4001) }, ['message']);
  });

  test('organization and role: required unless donor or volunteer/mentor', async () => {
    for (const type of ['funder', 'business', 'nonprofit']) {
      await expectSentBack({ type, organization: '', role: '' }, ['organization', 'role']);
    }
    // "Other" is no longer a choice, so it is refused like any unknown kind.
    await expectSentBack({ type: 'other' }, ['type']);
    for (const type of ['donor', 'volunteer_mentor']) {
      const email = uniqueEmail(type);
      const { res } = await send({ type, email, organization: '', role: '' });
      assert.equal(res.headers.location, '/get-involved/universities');
      const [inquiry] = await inquiriesFor(email);
      assert.equal(inquiry.organization_and_role, null);
      const record = await db('crm_records').where({ id: inquiry.record_id }).first();
      assert.equal(record.record_kind, 'individual');
      assert.equal(record.display_name, 'Ana Tester');
    }
  });

  test('giving range: donors and funders only', async () => {
    await expectSentBack({ type: 'donor', giving_range: '' }, ['giving_range']);
    await expectSentBack({ type: 'funder', giving_range: '999' }, ['giving_range']);
    // Without JavaScript a nonprofit can still pick one; it is not stored (§5.2).
    const email = uniqueEmail('np');
    await send({ type: 'nonprofit', email });
    const [inquiry] = await inquiriesFor(email);
    assert.equal(inquiry.giving_range_id, null);
  });

  test('university and program: universities only, and the university is the organization', async () => {
    await expectSentBack({ type: 'university', organization: '', university: '', program: '' }, ['university', 'program']);
    const email = uniqueEmail('uni');
    await send({ type: 'university', email, organization: '', university: 'Example University', program: 'Information Systems', role: 'Professor' });
    const [inquiry] = await inquiriesFor(email);
    assert.equal(inquiry.university_program, 'Example University, Information Systems');
    assert.equal(inquiry.organization_and_role, 'Example University, Professor', 'not asked twice (WCAG 3.3.7)');
    const record = await db('crm_records').where({ id: inquiry.record_id }).first();
    assert.equal(record.display_name, 'Example University');

    const other = uniqueEmail('not-uni');
    await send({ type: 'funder', email: other, university: 'Stray University', program: 'Stray' });
    assert.equal((await inquiriesFor(other))[0].university_program, null);

    // An organization typed before switching to University (or, without JavaScript,
    // into the box universities don't use) is not asked of universities, so not kept.
    const stale = uniqueEmail('stale-org');
    await send({ type: 'university', email: stale, organization: 'Stale Org From Business', university: 'Real University', program: 'Engineering', role: 'Lecturer' });
    const [uni] = await inquiriesFor(stale);
    assert.equal(uni.organization_and_role, 'Real University, Lecturer');
    assert.equal((await db('crm_records').where({ id: uni.record_id }).first()).display_name, 'Real University');
  });

  test('state: required for the United States, not stored for other countries', async () => {
    await expectSentBack({ country: 'US', state: '' }, ['state']);
    await expectSentBack({ country: 'US', state: 'XX' }, ['state']);
    await expectSentBack({ country: 'ZZ' }, ['country']);
    const email = uniqueEmail('sb');
    await send({ country: 'SB', state: 'UT', email });
    const [inquiry] = await inquiriesFor(email);
    assert.equal(inquiry.country_code, 'SB');
    assert.equal(inquiry.region, null);
  });
});

// Suspected spam is stored and flagged (so staff can review it) but never emailed or
// counted as a real inquiry, and the visitor sees the same thank-you, so a spammer
// learns nothing about which rule caught them.
describe('spam controls (§15)', () => {
  test('the rules on their own', () => {
    const now = Date.now();
    assert.equal(checkRenderTime(signRenderTime(now - 5000), now), null);
    assert.equal(checkRenderTime(signRenderTime(now - 2999), now), 'too_fast');
    assert.equal(checkRenderTime(signRenderTime(now - 24 * HOUR - 1), now), 'expired');
    assert.equal(checkRenderTime(signRenderTime(now - 23 * HOUR), now), null);
    const stamp = signRenderTime(now - 60_000);
    assert.equal(checkRenderTime(stamp.replace(/^\d+/, String(now - 10 * 60_000)), now), 'bad_timestamp', 'backdating breaks the signature');
    assert.equal(checkRenderTime('', now), 'missing_timestamp');
    assert.equal(checkRenderTime('garbage', now), 'bad_timestamp');
    assert.equal(countLinks('see https://a.org, http://b.org and www.c.org or <a href="x">d</a> [url=e]'), 5);
    assert.equal(countLinks('Our site is example.org'), 0);
    assert.equal(spamCheck({ honeypot: 'http://x', timestamp: stamp, text: '' }, now), 'honeypot');
    assert.equal(SPAM_RULES.honeypotField, 'website');
  });

  async function expectSpam(over, reasonKey) {
    const email = uniqueEmail('spam');
    const { res, visitor: v } = await send({ ...over, email });
    assert.equal(res.status, 303, 'a script sees the same answer as a person');
    assert.equal(res.headers.location, '/get-involved/universities');
    const [inquiry] = await inquiriesFor(email);
    assert.ok(inquiry, 'suspected spam is stored, never dropped');
    assert.equal(inquiry.is_spam, true);
    assert.ok(inquiry.spam_reason.startsWith(`${reasonKey}:`), inquiry.spam_reason);
    assert.deepEqual(await emailsFor(inquiry.id), [], 'nobody is emailed about spam');
    const contact = await db('crm_contacts').where({ id: inquiry.contact_id }).first();
    assert.equal(contact.newsletter_opt_in, false, 'spam never subscribes anyone');
    const record = await db('crm_records').where({ id: inquiry.record_id }).first();
    assert.equal(record.owner_id, null);
    const flash = await v.a.get('/contact').expect(200);
    assert.match(flash.text, /Thank you\. Your message has been sent/);
  }

  test('the honeypot', async () => {
    await expectSpam({ website: 'https://cheap-pills.example' }, 'honeypot');
  });

  test('the signed render time: under 3 s, over 24 h, altered or missing', async () => {
    await expectSpam({ form_ts: signRenderTime() }, 'too_fast');
    await expectSpam({ form_ts: signRenderTime(Date.now() - 25 * HOUR) }, 'expired');
    await expectSpam({ form_ts: signRenderTime(Date.now() - 5000).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) }, 'bad_timestamp');
    await expectSpam({ form_ts: undefined }, 'missing_timestamp');
  });

  test('more than 3 links', async () => {
    await expectSpam({ message: 'http://a.example http://b.example http://c.example http://d.example' }, 'too_many_links');
    const email = uniqueEmail('three-links');
    await send({ email, message: 'Our site https://a.example, our report https://b.example and https://c.example' });
    assert.equal((await inquiriesFor(email))[0].is_spam, false, 'three links are fine');
  });

  test('a form sent back for fixing keeps its first time stamp, so sending it again at once is not spam', async () => {
    const v = await visitor();
    const opened = signRenderTime(Date.now() - 20_000);
    const email = uniqueEmail('fixing');
    // A donor without JavaScript forgets the giving range; the server sends it back.
    const first = await send({ type: 'donor', email, giving_range: '', organization: '', role: '', form_ts: opened, source_page: '/contact' }, v);
    assert.equal(first.res.headers.location, '/contact#inquiry-errors');
    const page = await v.a.get('/contact').expect(200);
    const stamp = parse(page.text).querySelector('input[name=form_ts]').getAttribute('value');
    assert.equal(stamp, opened, 'the page carries the stamp from when the form was first opened');
    // They choose a range and send straight away, well inside 3 s of the page reload.
    await send({ type: 'donor', email, organization: '', role: '', form_ts: stamp, source_page: '/contact' }, v);
    const [inquiry] = await inquiriesFor(email);
    assert.equal(inquiry.is_spam, false, inquiry.spam_reason);
    assert.ok(inquiry.auto_reply_sent_at);

    // An altered stamp is never carried over: the page signs a fresh one.
    const w = await visitor();
    await send({ type: 'donor', email: uniqueEmail('forged'), giving_range: '', form_ts: 'forged.stamp', source_page: '/contact' }, w);
    const again = parse((await w.a.get('/contact').expect(200)).text).querySelector('input[name=form_ts]').getAttribute('value');
    assert.notEqual(again, 'forged.stamp');
    assert.equal(checkRenderTime(again, Date.now() + 5000), null);
  });

  test('a web address in the name is spam, so SRCA never emails it to anyone', async () => {
    assert.equal(spamCheck({ timestamp: signRenderTime(Date.now() - 5000), text: 'hi', name: 'Claim at https://prize.example/now' }), 'link_in_name');
    assert.equal(spamCheck({ timestamp: signRenderTime(Date.now() - 5000), text: 'hi', name: 'Ana Tester' }), null);
    await expectSpam({ name: 'You won! Claim at https://claim-prize.example/now before Friday', message: 'hi' }, 'link_in_name');
    await expectSpam({ name: 'Visit www.claim-prize.example', message: 'hi' }, 'link_in_name');
  });

  test('the auto-reply greets by name only when it reads like a name (§15 minimal data in emails)', async () => {
    for (const ok of ['Ana Tester', "Seán O'Brien-Núñez", 'J. R. Smith', '李小龙', 'Mere  Tuhaka']) {
      assert.equal(greetingName(ok), ok.replace(/\s+/g, ' '), ok);
    }
    for (const bad of [
      'you won US$5,000! Claim at claim-prize.example/now',
      'Visit claim-prize.com today',
      'Call +1 800 555 0100',
      'name@example.org',
      '<b>Bold</b>',
      'one two three four five six seven',
      'A'.repeat(61),
      '',
    ]) {
      assert.equal(greetingName(bad), null, bad);
    }

    // What actually leaves through SES (a stand-in client here: nothing is sent).
    const sent = [];
    emailService.setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: `fake-${sent.length}` }) } });
    try {
      const target = `reflect-${process.pid}-${++seq}@solomonriseandcare.org`;
      await send({ email: target, name: 'You won! Claim at claim-prize.example/now before Friday', message: 'hi there' });
      const reply = sent.find((m) => m.Destination.ToAddresses.includes(target));
      assert.ok(reply, 'the person still gets their auto-reply');
      const text = reply.Content.Simple.Body.Text.Data;
      assert.match(text, /^Hello there,/, 'greeted with the neutral CMS word');
      assert.doesNotMatch(text + reply.Content.Simple.Body.Html.Data, /claim-prize|won|Friday/i, 'no visitor text reaches a stranger');

      const named = `named-${process.pid}-${++seq}@solomonriseandcare.org`;
      await send({ email: named, name: 'Mere Tuhaka', message: 'hello again' });
      assert.match(sent.find((m) => m.Destination.ToAddresses.includes(named)).Content.Simple.Body.Text.Data, /^Hello Mere Tuhaka,/);
    } finally {
      emailService.setEmailTransportForTests();
    }
  });

  test('an identical message within 10 minutes: ignored from the same address, spam from another', async () => {
    const email = uniqueEmail('twice');
    const message = `Exactly the same words ${seq}`;
    const v = await visitor();
    const first = await send({ email, message }, v);
    const again = await send({ email: email.toUpperCase(), message }, v);
    assert.equal(again.res.headers.location, first.res.headers.location);
    const rows = await inquiriesFor(email);
    assert.equal(rows.length, 1, 'a double send is one inquiry');
    assert.equal((await emailsFor(rows[0].id)).filter((e) => e.template_key === 'inquiry_auto_reply').length, 1, 'and one auto-reply');

    await expectSpam({ message }, 'repeated_message');

    // After 10 minutes the same words are a new inquiry again.
    await db('inquiries').where({ id: rows[0].id }).update({ submitted_at: db.raw("now() - interval '11 minutes'") });
    await db('inquiries').where('message', message).andWhere('is_spam', true).update({ submitted_at: db.raw("now() - interval '11 minutes'") });
    await send({ email, message }, v);
    assert.equal((await inquiriesFor(email)).length, 2);
  });
});

// Only accepted posts count toward the limits, so a person fixing mistakes is never
// locked out, while a script posting real inquiries is.
describe('rate limits (§15)', () => {
  test('3 per hour per email', async () => {
    const email = uniqueEmail('limit-email');
    for (let i = 0; i < 3; i += 1) {
      const { res } = await send({ email, message: `Message number ${i}` }, undefined, { keepLimits: true });
      assert.equal(res.status, 303);
    }
    const { res } = await send({ email, message: 'One too many' }, undefined, { keepLimits: true });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers['retry-after']) > 0, 'the per-email 429 says when to come back');
    assert.equal((await inquiriesFor(email)).length, 3);
  });

  test('a form sent back for fixing is not counted: six bounces, then twenty accepted posts (FP-1; call 26)', async () => {
    const email = uniqueEmail('bounce');
    const v = await visitor();
    for (let i = 0; i < 6; i += 1) {
      const { res } = await send({ email, consent: undefined }, v, { keepLimits: true });
      assert.equal(res.status, 303);
      assert.match(res.headers.location, /#inquiry-errors$/);
    }
    for (let i = 0; i < 3; i += 1) {
      const { res } = await send({ email, message: `Fixed message ${i}` }, v, { keepLimits: true });
      assert.equal(res.status, 303);
      assert.doesNotMatch(res.headers.location, /#inquiry-errors$/, `accepted post ${i}`);
    }
    for (let i = 0; i < 17; i += 1) assert.equal((await send({}, v, { keepLimits: true })).res.status, 303);
    assert.equal((await inquiriesFor(email)).length, 3);
    assert.equal((await send({}, v, { keepLimits: true })).res.status, 429, 'the 21st accepted post is over the 20');
  });

  test('20 per hour per IP (call 26: was 5)', async () => {
    for (let i = 0; i < 20; i += 1) {
      const { res } = await send({ email: uniqueEmail('limit-ip') }, undefined, { keepLimits: true });
      assert.equal(res.status, 303);
    }
    const email = uniqueEmail('limit-ip');
    const { res } = await send({ email }, undefined, { keepLimits: true });
    assert.equal(res.status, 429);
    assert.equal((await inquiriesFor(email)).length, 0);
  });
});

// §9.4: one contact and one CRM record per email address. Matching is by email only,
// never by name or organization, and nothing merges duplicates automatically (the
// manual Merge left the screens in the final polish, DECISIONS §80 note).
describe('CRM intake (§9.4, §21.1 #9)', () => {
  test('the same email twice gives one contact and one record with two inquiries', async () => {
    const email = uniqueEmail('repeat');
    await send({ email, message: 'First message', newsletter: undefined });
    await send({ email: `  ${email.toUpperCase()} `, message: 'Second message', name: 'Different Spelling', newsletter: '1' });
    const rows = await inquiriesFor(email);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].record_id, rows[1].record_id);
    assert.equal(rows[0].contact_id, rows[1].contact_id);
    assert.equal(await db('crm_contacts').where({ email }).count('* as n').first().then((r) => r.n), 1);
    const contact = await db('crm_contacts').where({ id: rows[0].contact_id }).first();
    assert.equal(contact.name, 'Ana Tester', 'a later form never overwrites the name staff know');
    assert.equal(contact.newsletter_opt_in, true, 'a later opt-in is recorded');
    assert.ok(contact.newsletter_opt_in_at);
  });

  test('a new email under a known organization makes a separate contact: nothing detects duplicates (brief 2.5)', async () => {
    const first = uniqueEmail('org-a');
    await send({ email: first, organization: 'Solomon Water Partners', name: 'First Contact' });
    const second = uniqueEmail('org-b');
    await send({ email: second, organization: '  solomon water partners ', name: 'Second Contact' });
    const [a] = await inquiriesFor(first);
    const [b] = await inquiriesFor(second);
    assert.notEqual(a.record_id, b.record_id, 'never merged automatically: staff merge by hand');
    assert.equal(b.possible_duplicate_of, null);
    assert.equal(b.possible_duplicate_record_id, null);
  });

  test('a form from any of a contact\'s emails lands on that contact (multi-email matching)', async () => {
    const first = uniqueEmail('multi-a');
    await send({ email: first, organization: 'Multi Mail Trust', name: 'First Address' });
    const [a] = await inquiriesFor(first);
    const second = uniqueEmail('multi-b');
    await db('crm_contact_emails').insert({ record_id: a.record_id, email: second.toUpperCase(), is_primary: false });
    await send({ email: second, organization: 'A different name', name: 'Second Address', phone: '+677 700 1111' });
    const [b] = await inquiriesFor(second);
    assert.equal(b.record_id, a.record_id);
    assert.notEqual(b.contact_id, a.contact_id, 'its own person row');
    const phones = await db('crm_contact_phones').where({ record_id: a.record_id }).orderBy('id');
    assert.deepEqual(phones.map((p) => [p.phone, p.is_primary]), [['+1 (801) 555-0100', true], ['+677 700 1111', false]], 'the new number joins the contact; the first one stays main');
    await send({ email: second, organization: 'A different name', name: 'Second Address', phone: '677-700-1111', message: 'Again, same number.' });
    assert.equal((await db('crm_contact_phones').where({ record_id: a.record_id })).length, 2, 'the same digits are kept once');
  });

  test('a known contact under a new organization name is matched by email, not by name', async () => {
    const email = uniqueEmail('moved');
    await send({ email, organization: 'Old Employer' });
    await send({ email, organization: 'New Employer', message: 'Writing from my new job' });
    const rows = await inquiriesFor(email);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].record_id, rows[0].record_id);
    assert.equal(rows[1].possible_duplicate_of, null);
  });

  test('spam sent with a real person\'s address, then that person: their inquiry takes the record over (§9.4)', async () => {
    try {
      const address = uniqueEmail('borrowed');
      await send({ email: address, type: 'business', name: 'BUY CHEAP PILLS', organization: 'Spam Inc', role: 'Bot', phone: '000', website: 'https://pills.example', giving_range: undefined });
      const [spam] = await inquiriesFor(address);
      assert.equal(spam.is_spam, true);

      await send({ email: address, type: 'donor', name: 'Real Donor', organization: '', role: '', phone: '', country: 'SB', state: '', message: 'I would like to give.' });
      const [, real] = await inquiriesFor(address);
      assert.equal(real.is_spam, false);
      assert.equal(real.record_id, spam.record_id, 'still one contact per email');
      const record = await db('crm_records').where({ id: real.record_id }).first();
      assert.deepEqual(
        [record.display_name, record.record_kind, record.relationship_type, record.owner_id, record.status, record.country_code, record.region],
        ['Real Donor', 'individual', 'donor', null, 'new', 'SB', null],
      );
      const contact = await db('crm_contacts').where({ id: real.contact_id }).first();
      assert.deepEqual([contact.name, contact.role_title, contact.phone, contact.newsletter_opt_in], ['Real Donor', null, null, true]);
      const notes = await db('crm_notes').where({ record_id: record.id }).orderBy('id').select('kind', 'body');
      assert.ok(notes.some((n) => n.kind === 'system' && /looks like spam/.test(n.body)), 'staff can see why the details changed');
      const notified = (await emailsFor(real.id)).filter((e) => e.template_key === 'inquiry_notification');
      assert.ok(notified.length >= 1, 'staff are told about the real message');

      // From now on the record is the real person's: later answers only fill gaps.
      await send({ email: address, type: 'funder', name: 'Someone Else', organization: 'Other Org', message: 'A third message' });
      const later = await db('crm_records').where({ id: record.id }).first();
      assert.equal(later.display_name, 'Real Donor');
      assert.equal((await db('crm_contacts').where({ id: contact.id }).first()).name, 'Real Donor');
    } finally {
      // nothing to undo
    }
  });

  test('a record staff added by hand is never taken over, even if only spam has used its address', async () => {
    const address = uniqueEmail('hand-added');
    const [rec] = await db('crm_records')
      .insert({ display_name: 'Coral Reef Trust', record_kind: 'organization', relationship_type: 'funder', country_code: 'AU' })
      .returning('id');
    await db('crm_contacts').insert({ record_id: rec.id, name: 'Known Person', email: address, is_primary: true });
    await send({ email: address, website: 'https://pills.example', name: 'Bot' });
    await send({ email: address, name: 'Known Person Again', organization: 'Something Else' });
    const record = await db('crm_records').where({ id: rec.id }).first();
    assert.equal(record.display_name, 'Coral Reef Trust');
    assert.equal((await db('crm_contacts').where({ email: address }).first()).name, 'Known Person');
  });

  test('the intake service refuses what the database would (consent, message length)', async () => {
    const base = {
      type: 'other', name: 'Direct', email: uniqueEmail('direct'), organization: 'Org', role: 'Role', countryCode: 'SB',
      pillarKeys: ['education'], supportKeys: ['expertise'], message: 'Hello', sourcePage: '/contact',
    };
    await assert.rejects(receiveInquiry({ ...base, consent: false }));
    await assert.rejects(receiveInquiry({ ...base, consent: true, message: 'x'.repeat(4001) }));
    const ok = await receiveInquiry({ ...base, consent: true });
    assert.equal(ok.status, 'created');
    assert.equal(ok.newRecord, true);
  });
});

// ---------------------------------------------------------------------------------
// The form's modes (team request, 2026-12-01)

// The same form in two other modes: Donate (a project or "needed most", plus ways to
// give) and Get involved (every kind laid out). Each mode asks and keeps only its own
// fields, so a crafted post can't store answers the visible form never asked for.
describe('Donate and Get involved: the form in steps, and with every kind laid out', () => {
  let ways;
  before(async () => {
    const { syncRegistry } = await import('../../src/services/cms.js');
    await syncRegistry();
    ways = await db('content_list_items as i')
      .join('content_lists as l', 'l.id', 'i.list_id')
      .where({ 'l.key': 'donate.ways.items', 'i.status': 'published' })
      .orderBy(['i.sort_order', 'i.id'])
      .pluck('i.id');
    assert.equal(ways.length, 4, 'the four starting ways to give');
  });

  /** Send the form and expect it back with exactly these fields to fix, nothing stored. */
  async function expectSentBack(over, expectedErrors) {
    const email = over.email ?? uniqueEmail('invalid');
    const { res, visitor: v } = await send({ ...over, email });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `${over.source_page ?? '/get-involved/universities'}#inquiry-errors`);
    const kept = await keptForm(v.sid);
    assert.deepEqual(Object.keys(kept.errors), expectedErrors);
    assert.equal((await inquiriesFor(email)).length, 0, 'nothing stored');
    return kept;
  }

  /** A donor on the Donate page: no areas or support boxes, a project and ways to give. */
  const donation = (over = {}) => ({
    form_mode: 'donate',
    type: 'donor',
    organization: '',
    role: '',
    pillars: undefined,
    support: undefined,
    project: project.published.slug,
    ways: [String(ways[0]), String(ways[3])],
    source_page: '/get-involved/donate',
    ...over,
  });

  test('a donation names the project, keeps the ways to give and takes the area from the project', async () => {
    const email = uniqueEmail('donate');
    const { res } = await send(donation({ email }));
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/get-involved/donate');
    const [inquiry] = await inquiriesFor(email);
    assert.equal(inquiry.project_id, project.published.id);
    assert.equal(inquiry.ways_to_give, 'One-time gift; In-kind or skills');
    const pillars = await db('inquiry_pillars as ip').join('pillars as p', 'p.id', 'ip.pillar_id').where('ip.inquiry_id', inquiry.id).pluck('p.key');
    assert.deepEqual(pillars, ['basic_needs'], 'the water project’s area');
    assert.equal((await db('inquiry_support_types').where({ inquiry_id: inquiry.id })).length, 0);
  });

  test('"Where it\'s needed most" is a gift to SRCA with no project', async () => {
    const email = uniqueEmail('general');
    const { res } = await send(donation({ email, project: '_general' }));
    assert.equal(res.headers.location, '/get-involved/donate');
    const [inquiry] = await inquiriesFor(email);
    assert.equal(inquiry.project_id, null);
    assert.equal(inquiry.ways_to_give, 'One-time gift; In-kind or skills');
  });

  test('Donate needs a project (or needed most) and at least one way to give', async () => {
    await expectSentBack(donation({ project: '', ways: undefined }), ['project', 'ways']);
    await expectSentBack(donation({ ways: ['999999999'] }), ['ways']);
    await expectSentBack(donation({ project: project.draft.slug }), ['project']);
  });

  test('the standard form still needs areas and support; Get involved needs a kind chosen', async () => {
    await expectSentBack({ pillars: undefined, support: undefined }, ['pillars', 'support']);
    await expectSentBack({ form_mode: 'open', type: undefined }, ['type']);
  });
});
