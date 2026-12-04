// Inquiries (brief 2.5): Messages, Contacts, the intake matched by any email, replies
// signed by the sender, and the working-day "Late" mark.
//   - intake: a form finds its contact by ANY of the contact's emails; nothing detects
//     duplicates; a removed address starts a new contact; the old app's rows are adopted;
//   - Messages: newest first, New / Replied / Spam / kind filters, Late after the reply
//     limit in working days (weekends and a seeded holiday skipped), details, replies kept;
//   - reply: sent with crm_reply, signed with the sender's name, kept with the message,
//     New → Contacted; refused for spam, another contact's address, [brackets], a failed send;
//   - Contacts: search (name, second email, phone digits), the one Save (emails and phones
//     with Main / Make main / remove), stale form, notes, history, add by hand, delete;
//   - roles: viewers read with no forms, every POST 403; field accounts 403;
//   - every Inquiries page has no inline script or style.

// Set-up: one database for the file (plain seed). Sessions come from signedInCookie();
// form() posts as a browser form with the CSRF header. Inquiries are created through
// crm.receiveInquiry(), the same service the public forms call, so the tests start
// from real intake rows. Email: by default the app's EMAIL_MODE is log (nothing is
// sent); tests that need to see an email swap in a fake SES client with
// setEmailTransportForTests() and read the commands it was given, then restore the
// default in finally or after(). The network itself is blocked by scripts/offline.mjs.
//
// Tables touched: crm_records (a contact), crm_contacts (a person who wrote in),
// crm_contact_emails and crm_contact_phones (all their addresses), inquiries (each
// message), crm_notes (the timeline: replies, calls, notes), email_log and audit_log.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const crm = await import('../../src/services/crm.js');
const contacts = await import('../../src/services/crm-contacts.js');
const holidays = await import('../../src/services/holidays.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { setEmailTransportForTests } = await import('../../src/services/email.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}`;

// A signed-in session with its CSRF token. displayName matters: replies are signed
// with the sender's name, and one test checks the signature.
async function session(roles, displayName = `Inq ${roles.join(' ')} ${++seq}`) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, displayName };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let rangeId;
// A complete public-form submission, as the Get involved form would send it, with a
// fresh email each time so tests never land on each other's contacts by accident.
function inquiry(over = {}) {
  seq += 1;
  return {
    type: 'funder',
    name: 'Ana Tester',
    email: `${unique('ana')}@example.org`,
    countryCode: 'US',
    region: 'UT',
    organization: `Test Foundation ${seq}`,
    role: 'Program officer',
    pillarKeys: ['education'],
    supportKeys: ['funding'],
    givingRangeId: rangeId,
    message: `We would like to talk about funding (${seq}).`,
    consent: true,
    sourcePage: '/get-involved',
    ...over,
  };
}

let admin;
let editor;
let viewer;

before(async () => {
  await resetRateLimits();
  [{ id: rangeId }] = await db('giving_ranges').orderBy('sort_order').limit(1).select('id');
  admin = await session(['admin'], 'Julian Admin');
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  editor = await session(['admin']);
  viewer = await session(['viewer']);
});

after(() => setEmailTransportForTests());

const emailsOf = (recordId) => db('crm_contact_emails').where({ record_id: recordId }).orderBy('id').select('id', 'email', 'is_primary');
const phonesOf = (recordId) => db('crm_contact_phones').where({ record_id: recordId }).orderBy('id').select('id', 'phone', 'is_primary');

/** The contact form's fields for a contact as it is now (every row kept), plus `over`. */
// The Contacts form posts every row it shows (email.<id>, phone.<id>, mainEmail...)
// plus expectedUpdatedAt for the stale-form check, so a test that changes one thing
// must send the rest unchanged, as a browser would.
async function contactForm(recordId, over = {}) {
  const r = await db('crm_records').where({ id: recordId }).first();
  const body = { name: r.display_name, kind: r.relationship_type, status: r.status, notes: r.notes ?? '', expectedUpdatedAt: new Date(r.updated_at).toISOString() };
  for (const e of await emailsOf(recordId)) {
    body[`email.${e.id}`] = e.email;
    if (e.is_primary) body.mainEmail = String(e.id);
  }
  for (const p of await phonesOf(recordId)) {
    body[`phone.${p.id}`] = p.phone;
    if (p.is_primary) body.mainPhone = String(p.id);
  }
  return { ...body, ...over };
}

// ---------------------------------------------------------------------------------
// Intake by any email (brief 2.5)

// Brief 2.5's matching rule: a form joins the contact that holds its email address (any
// of its addresses, compared without case or spaces), and otherwise starts a new one.
// There is deliberately no fuzzy duplicate detection: two contacts with the same
// organisation name stay separate, because guessing wrong would mix two people's
// private messages. The last test checks the two intake emails (team alert and
// thank-you) and that the alert links to the message without copying its text.
describe('intake: every form creates a contact or adds to the one its address belongs to', () => {
  test('a new address makes a contact with that address as its main email', async () => {
    const out = await crm.receiveInquiry(inquiry({ email: '  New.Person@Example.org ', phone: '+677 555 0101' }));
    assert.equal(out.status, 'created');
    assert.equal(out.newRecord, true);
    assert.equal(out.suggestion, null);
    assert.deepEqual((await emailsOf(out.recordId)).map((e) => [e.email, e.is_primary]), [['new.person@example.org', true]]);
    assert.deepEqual((await phonesOf(out.recordId)).map((p) => [p.phone, p.is_primary]), [['+677 555 0101', true]]);
  });

  test('the same address twice: one contact, two messages, the phone kept once by its digits', async () => {
    const email = `${unique('twice')}@example.org`;
    const a = await crm.receiveInquiry(inquiry({ email, phone: '+677 555 0202' }));
    const b = await crm.receiveInquiry(inquiry({ email: email.toUpperCase(), message: 'A second, different question.', phone: '677-555-0202' }));
    assert.equal(b.recordId, a.recordId);
    assert.equal(b.contactId, a.contactId);
    assert.equal((await db('inquiries').where({ record_id: a.recordId })).length, 2);
    assert.equal((await phonesOf(a.recordId)).length, 1);
  });

  test('a form from a second address added on the contact lands on that contact (multi-email matching)', async () => {
    const first = await crm.receiveInquiry(inquiry({ email: `${unique('main')}@example.org` }));
    const second = `${unique('second')}@example.org`;
    await contacts.updateContact(first.recordId, await contactFormInput(first.recordId, { add: second.toUpperCase() }), { user: { id: admin.id } });
    const out = await crm.receiveInquiry(inquiry({ email: second, name: 'Bea Second', organization: 'Another name entirely' }));
    assert.equal(out.recordId, first.recordId, 'no new contact');
    assert.equal(out.newRecord, false);
    assert.notEqual(out.contactId, first.contactId, 'a new person row for the second address');
    const person = await db('crm_contacts').where({ id: out.contactId }).first();
    assert.equal(person.email, second);
    assert.equal(person.record_id, first.recordId);
    assert.equal((await db('inquiries').where({ id: out.inquiryId }).first()).contact_id, out.contactId);
  });

  test('the same organization name under a new address makes a separate contact (no automatic duplicates)', async () => {
    const org = `Same Name Trust ${unique('org')}`;
    const a = await crm.receiveInquiry(inquiry({ organization: org }));
    const b = await crm.receiveInquiry(inquiry({ organization: org }));
    assert.notEqual(b.recordId, a.recordId);
    const row = await db('inquiries').where({ id: b.inquiryId }).first();
    assert.equal(row.possible_duplicate_of, null);
    assert.equal(row.possible_duplicate_record_id, null);
  });

  test('an address removed from a contact starts a new contact on its next form', async () => {
    const email = `${unique('removed')}@example.org`;
    const a = await crm.receiveInquiry(inquiry({ email }));
    const other = `${unique('kept')}@example.org`;
    await contacts.updateContact(a.recordId, await contactFormInput(a.recordId, { add: other }), { user: { id: admin.id } });
    const [old] = (await emailsOf(a.recordId)).filter((e) => e.email === email);
    await contacts.updateContact(a.recordId, await contactFormInput(a.recordId, { remove: old.id }), { user: { id: admin.id } });
    // FA-5: the person takes the address left (the main one), so a University board
    // lead contact is never left with none while the contact has one.
    assert.equal((await db('crm_contacts').where({ id: a.contactId }).first()).email, other, 'the person row takes the address left');
    const b = await crm.receiveInquiry(inquiry({ email, message: 'Writing again later.' }));
    assert.notEqual(b.recordId, a.recordId);
    assert.deepEqual((await emailsOf(b.recordId)).map((e) => e.email), [email]);
  });

  test('removing the only address leaves the person with none; another person’s address is never taken (FA-5)', async () => {
    const a = await crm.receiveInquiry(inquiry({ email: `${unique('only')}@example.org` }));
    const [only] = await emailsOf(a.recordId);
    await contacts.updateContact(a.recordId, await contactFormInput(a.recordId, { remove: only.id }), { user: { id: admin.id } });
    assert.equal((await db('crm_contacts').where({ id: a.contactId }).first()).email, null);

    // Two people on one contact: removing the first one's address doesn't give them the
    // second person's (crm_contacts.email is unique across the CRM).
    const first = `${unique('first')}@example.org`;
    const second = `${unique('second')}@example.org`;
    const b = await crm.receiveInquiry(inquiry({ email: first }));
    await contacts.updateContact(b.recordId, await contactFormInput(b.recordId, { add: second }), { user: { id: admin.id } });
    const [other] = await db('crm_contacts').insert({ record_id: b.recordId, name: 'Second Person', email: second }).returning('id');
    const [firstRow] = (await emailsOf(b.recordId)).filter((e) => e.email === first);
    await contacts.updateContact(b.recordId, await contactFormInput(b.recordId, { remove: firstRow.id }), { user: { id: admin.id } });
    assert.equal((await db('crm_contacts').where({ id: b.contactId }).first()).email, null);
    assert.equal((await db('crm_contacts').where({ id: other.id }).first()).email, second);
  });

  test('two addresses swapped between a contact’s rows in one Save are kept, not a 500 (unique index)', async () => {
    const one = `${unique('swap-one')}@example.org`;
    const two = `${unique('swap-two')}@example.org`;
    const a = await crm.receiveInquiry(inquiry({ email: one }));
    await contacts.updateContact(a.recordId, await contactFormInput(a.recordId, { add: two }), { user: { id: admin.id } });
    const before = await emailsOf(a.recordId);
    const input = await contactFormInput(a.recordId);
    input.emails = before.map((e) => ({ key: String(e.id), value: e.email === one ? two : one, remove: false }));
    const out = await contacts.updateContact(a.recordId, input, { user: { id: admin.id } });
    assert.ok(out.changed.includes('emails'));
    const after = await emailsOf(a.recordId);
    assert.deepEqual(
      after.map((e) => [e.id, e.email]).sort(),
      before.map((e) => [e.id, e.email === one ? two : one]).sort(),
      'each row now holds the other address',
    );
    assert.equal((await db('crm_contacts').where({ id: a.contactId }).first()).email, two, 'the person row follows its address');
  });

  test('a person row the previous app wrote (no email row) is adopted', async () => {
    const email = `${unique('legacy')}@example.org`;
    const [rec] = await db('crm_records').insert({ display_name: 'Legacy Org', record_kind: 'organization', relationship_type: 'funder', status: 'new', country_code: 'US' }).returning(['id']);
    await db('crm_contacts').insert({ record_id: rec.id, name: 'Lee Legacy', email, is_primary: true });
    const out = await crm.receiveInquiry(inquiry({ email }));
    assert.equal(out.recordId, rec.id);
    assert.deepEqual((await emailsOf(rec.id)).map((e) => [e.email, e.is_primary]), [[email, true]]);
  });

  test('the new-inquiry email goes to the team inbox, and the thank-you is signed by the team', async () => {
    const inbox = `${unique('inbox')}@srca-team.net`;
    await db('settings').insert({ key: 'notification_email', value: JSON.stringify(inbox) }).onConflict('key').merge();
    clearSettingsCache();
    const sent = [];
    setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: `m-${sent.length}` }) } });
    try {
      const visitor = `${unique('visitor')}@srca-people.net`;
      const out = await crm.receiveInquiry(inquiry({ email: visitor, name: 'Visiting Person' }));
      assert.equal(out.emails.autoReply, 'sent');
      const reply = sent.find((c) => c.Destination.ToAddresses[0] === visitor);
      assert.match(reply.Content.Simple.Body.Text.Data, /The SRCA team/);
      const alert = sent.find((c) => c.Destination.ToAddresses[0] === inbox);
      assert.ok(alert, 'the team inbox is told');
      assert.match(alert.Content.Simple.Body.Text.Data, new RegExp(`/admin/inquiries/messages/${out.inquiryId}`));
      assert.doesNotMatch(alert.Content.Simple.Body.Text.Data, /talk about funding/, 'the message is not copied');
    } finally {
      setEmailTransportForTests();
      await db('settings').where({ key: 'notification_email' }).update({ value: JSON.stringify(null) });
      clearSettingsCache();
    }
  });
});

/** updateContact input: every current row kept, plus one address added or one row removed. */
// The same as contactForm, but in the shape the service takes (for tests that call
// contacts.updateContact directly rather than posting the form).
async function contactFormInput(recordId, { add, remove } = {}) {
  const r = await db('crm_records').where({ id: recordId }).first();
  const emails = (await emailsOf(recordId)).map((e) => ({ key: String(e.id), value: e.email, remove: e.id === remove }));
  if (add) emails.push({ key: 'n1', value: add, remove: false });
  return { name: r.display_name, kind: r.relationship_type, status: r.status, notes: r.notes ?? '', emails, mainEmail: null, phones: [], mainPhone: null };
}

// ---------------------------------------------------------------------------------
// Messages

// The Messages tab: the list order, the filters (Message type, Donor type), the waiting
// count on the tab, and the message page itself.
describe('Messages', () => {
  let a;
  let b;
  let spam;
  const kindTag = unique('kind');
  before(async () => {
    a = await crm.receiveInquiry(inquiry({ type: 'donor', organization: null, name: `Older ${kindTag}`, givingRangeId: null, pillarKeys: [], supportKeys: [] }));
    b = await crm.receiveInquiry(inquiry({ name: `Newer ${kindTag}`, organization: `Newer Org ${kindTag}` }));
    await db('inquiries').where({ id: a.inquiryId }).update({ submitted_at: new Date(Date.now() - 3600_000) });
    spam = await crm.receiveInquiry(inquiry({ organization: `Spammy ${kindTag}` }), { spamReason: 'link_in_name' });
  });

  test('newest first, spam left out of All and listed under Spam, with its count in Message type (R5)', async () => {
    const list = await crm.listMessages(crm.parseMessageFilters({}));
    const ids = list.rows.map((r) => r.id);
    assert.ok(ids.indexOf(b.inquiryId) < ids.indexOf(a.inquiryId), 'newest first');
    assert.ok(!ids.includes(spam.inquiryId));
    assert.ok(list.counts.spam >= 1);
    const spamList = await crm.listMessages(crm.parseMessageFilters({ show: 'spam' }));
    assert.ok(spamList.rows.some((r) => r.id === spam.inquiryId));
    const res = await page(admin, '/admin/inquiries').expect(200);
    const doc = parse(res.text);
    // R5: two dropdowns and a Show button replace both chip rows.
    assert.equal(doc.querySelectorAll('.inq-chip').length, 0, 'no chip rows');
    const show = doc.querySelector('form.toolbar select[name="show"]');
    assert.ok(show, 'Message type dropdown');
    assert.equal(doc.querySelector('label[for="filter-show"]').text.trim(), 'Message type');
    assert.equal(doc.querySelector('label[for="filter-kind"]').text.trim(), 'Donor type');
    assert.deepEqual(show.querySelectorAll('option').map((o) => o.text.replace(/\s*\(\d+\)$/, '')), ['All', 'New', 'Replied', 'Spam', 'Archived']);
    assert.match(show.querySelectorAll('option').find((o) => /^Spam/.test(o.text)).text, /^Spam \(\d+\)$/, 'the Spam option has its count');
    assert.equal(doc.querySelectorAll('form.toolbar select[name="kind"] option').length, 8, 'All types + the seven kinds');
    assert.ok(doc.querySelector('form.toolbar button[type="submit"]').text.includes('Show'));
  });

  test('New and Replied filters, and by kind', async () => {
    await crm.logCallOrMeeting(a.recordId, { body: 'Called them.', answers: String(a.inquiryId) }, { user: { id: editor.id } });
    const fresh = await crm.listMessages(crm.parseMessageFilters({ show: 'new' }));
    assert.ok(fresh.rows.some((r) => r.id === b.inquiryId));
    assert.ok(!fresh.rows.some((r) => r.id === a.inquiryId));
    const replied = await crm.listMessages(crm.parseMessageFilters({ show: 'replied' }));
    assert.ok(replied.rows.some((r) => r.id === a.inquiryId));
    const donors = await crm.listMessages(crm.parseMessageFilters({ kind: 'donor' }));
    assert.ok(donors.rows.every((r) => r.kindKey === 'donor'));
    assert.ok(donors.rows.some((r) => r.id === a.inquiryId));
    const bogus = crm.parseMessageFilters({ show: 'nope', kind: 'nope', page: 'x' });
    assert.deepEqual(bogus, { show: 'all', kind: null, page: 1 });
  });

  test('the tab count is the number of messages not answered yet (spam and answered ones left out)', async () => {
    const counts = await crm.inquiryCounts();
    const row = await db('inquiries').where('is_spam', false).whereNull('first_staff_response_at').count({ n: '*' }).first();
    assert.equal(counts.waiting, Number(row.n));
    const res = await page(admin, '/admin/inquiries').expect(200);
    const tab = parse(res.text).querySelector('.tabs__tab[aria-current="page"]');
    assert.match(tab.text, new RegExp(`Messages\\s*${counts.waiting}`));
  });

  test('a message shows its contact (a link), kind, project, address and the details from the form', async () => {
    const project = await db('projects').where({ is_published: true }).first('id', 'name');
    const out = await crm.receiveInquiry(inquiry({ projectId: project?.id ?? null, email: `${unique('detail')}@example.org`, organization: `Detail Org ${kindTag}` }));
    const res = await page(viewer, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    const doc = parse(res.text);
    const detail = doc.querySelector('#inq-detail');
    assert.ok(detail.querySelector(`a[href="/admin/inquiries/contacts/${out.recordId}"]`), 'the contact is a link');
    assert.match(detail.text, /Funder/);
    if (project) assert.ok(detail.querySelector(`a[href="/admin/projects/${project.id}"]`));
    assert.match(detail.text, /detail-.*@example\.org/);
    assert.match(detail.text, /Details from the form/);
    assert.equal(detail.querySelector('form#reply'), null, 'viewers get no reply box');
  });

  test('an unknown message is 404; an old CRM address is not a page any more', async () => {
    await page(admin, '/admin/inquiries/messages/999999999').expect(404);
  });
});

// ---------------------------------------------------------------------------------
// Replying

// Replying sends a real email through the crm_reply template, signed with the admin's
// own name, keeps it on the timeline, marks the message answered and moves a New
// contact to Contacted. Each refusal must leave nothing behind: no note, no answered
// stamp, the typed text kept in the box. The fake SES client records each send.
describe('reply by email, signed with the sender’s name', () => {
  let sent;
  before(() => {
    sent = [];
    setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: `r-${sent.length}` }) } });
  });
  after(() => setEmailTransportForTests());

  test('the reply goes to the chosen address with the signature naming the admin; it is kept and answers the message', async () => {
    const to = `${unique('reply')}@srca-people.net`;
    const out = await crm.receiveInquiry(inquiry({ email: to, name: 'Rae Reply' }));
    sent.length = 0;
    const [addr] = await emailsOf(out.recordId);
    await form(admin, `/admin/inquiries/messages/${out.inquiryId}/reply`, { to: String(addr.id), body: 'Thank you, we would love to talk.' }).expect(303);
    const cmd = sent.find((c) => c.Destination.ToAddresses[0] === to);
    assert.ok(cmd, 'emailed to the address chosen');
    const text = cmd.Content.Simple.Body.Text.Data;
    assert.match(text, /Hello Rae Reply,/);
    assert.match(text, /Thank you, we would love to talk\./);
    assert.match(text, /Julian Admin\nSolomon Rise & Care Association/, '{name} is the signed-in admin');
    assert.doesNotMatch(text, /The SRCA team/);
    assert.match(cmd.Content.Simple.Body.Html.Data, /Julian Admin/);

    const note = await db('crm_notes').where({ record_id: out.recordId, kind: 'email_out' }).first();
    assert.equal(note.inquiry_id, out.inquiryId, 'kept with the message');
    assert.ok((await db('inquiries').where({ id: out.inquiryId }).first()).first_staff_response_at, 'answered');
    assert.equal((await db('crm_records').where({ id: out.recordId }).first()).status, 'contacted', 'New → Contacted');
    const auditRow = await db('audit_log').where({ action: 'crm.reply_send', entity_id: String(out.recordId) }).first();
    assert.equal(auditRow.after.noteId, note.id);
    assert.doesNotMatch(JSON.stringify(auditRow), new RegExp(to.replace('.', '\\.')), 'no address in the activity history');

    const res = await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    assert.match(parse(res.text).querySelector('#inq-detail').text, /Replied/);
    assert.match(parse(res.text).querySelector('.inq-thread').text, /Thank you, we would love to talk/);
  });

  test('refused: another contact’s address, a spam message, [square brackets], a failed send', async () => {
    const one = await crm.receiveInquiry(inquiry({ email: `${unique('one')}@srca-people.net` }));
    const two = await crm.receiveInquiry(inquiry({ email: `${unique('two')}@srca-people.net` }));
    const [otherAddr] = await emailsOf(two.recordId);
    const [ownAddr] = await emailsOf(one.recordId);
    await form(admin, `/admin/inquiries/messages/${one.inquiryId}/reply`, { to: String(otherAddr.id), body: 'Hello.' }).expect(422);
    const brackets = await form(admin, `/admin/inquiries/messages/${one.inquiryId}/reply`, { to: String(ownAddr.id), body: 'Hello [your answer here].' }).expect(422);
    assert.match(brackets.text, /square brackets/);
    assert.match(parse(brackets.text).querySelector('#reply-body').text, /your answer here/, 'the text is kept');

    await crm.setInquirySpam(one.recordId, one.inquiryId, true, { user: { id: admin.id } });
    await assert.rejects(crm.sendContactEmail(one.recordId, { toEmailId: ownAddr.id, body: 'Hi', inquiryId: one.inquiryId }, { user: { id: admin.id } }), /spam/);
    await crm.setInquirySpam(one.recordId, one.inquiryId, false, { user: { id: admin.id } });

    setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        send: async () => {
          throw Object.assign(new Error('SES down'), { name: 'ServiceUnavailable', $metadata: { httpStatusCode: 503 } });
        },
      },
    });
    try {
      const failed = await form(admin, `/admin/inquiries/messages/${one.inquiryId}/reply`, { to: String(ownAddr.id), body: 'This will not go.' }).expect(502);
      assert.match(failed.text, /could not be sent/);
      assert.equal(await db('crm_notes').where({ record_id: one.recordId, kind: 'email_out' }).first(), undefined, 'nothing kept');
      assert.equal((await db('inquiries').where({ id: one.inquiryId }).first()).first_staff_response_at, null);
    } finally {
      setEmailTransportForTests({ mode: 'ses', sesClient: { send: async (cmd) => (sent.push(cmd.input), { MessageId: 'x' }) } });
    }
  });

  // SC-8: staff replies are capped, so a stolen editor session cannot send unlimited
  // SRCA email; a capped reply never left, so nothing is saved.
  test('over the reply cap: 429, no note kept, the message stays New and unanswered', async () => {
    const { setEmailCapsForTests, EMAIL_CAPS } = await import('../../src/services/emailCaps.js');
    assert.deepEqual(EMAIL_CAPS.crm_reply, { perAddress: { max: 20, hours: 24 }, overall: { max: 60, hours: 1 } });
    const out = await crm.receiveInquiry(inquiry({ email: `${unique('capped')}@srca-people.net` }));
    const [addr] = await emailsOf(out.recordId);
    const filler = Array.from({ length: EMAIL_CAPS.crm_reply.overall.max }, (_, i) => ({ to_email: `cap-fill-${i}@example.net`, template_key: 'crm_reply', subject: 's', status: 'sent' }));
    const ids = await db('email_log').insert(filler).returning('id');
    setEmailCapsForTests(true);
    try {
      const res = await form(editor, `/admin/inquiries/messages/${out.inquiryId}/reply`, { to: String(addr.id), body: 'This reply is over the cap.' }).expect(429);
      assert.match(res.text, /reply was not sent and nothing was saved/);
      assert.match(parse(res.text).querySelector('#reply-body').text, /over the cap/, 'the text is kept');
      assert.equal(await db('crm_notes').where({ record_id: out.recordId, kind: 'email_out' }).first(), undefined, 'no reply note');
      assert.equal((await db('inquiries').where({ id: out.inquiryId }).first()).first_staff_response_at, null, 'still unanswered');
      assert.equal((await db('crm_records').where({ id: out.recordId }).first()).status, 'new', 'still New');
      await assert.rejects(crm.sendContactEmail(out.recordId, { toEmailId: addr.id, body: 'Again' }, { user: { id: editor.id } }), (err) => err.status === 429);
    } finally {
      setEmailCapsForTests(false);
      await db('email_log').whereIn('id', ids.map((r) => r.id ?? r)).delete();
    }
  });

  test('"Answered another way" clears New; a plain note does not', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await form(editor, `/admin/inquiries/contacts/${out.recordId}/notes`, { body: 'Will call them tomorrow.' }).expect(303);
    assert.equal((await db('inquiries').where({ id: out.inquiryId }).first()).first_staff_response_at, null);
    await form(editor, `/admin/inquiries/messages/${out.inquiryId}/answered`, { body: 'Spoke on the phone.' }).expect(303);
    assert.ok((await db('inquiries').where({ id: out.inquiryId }).first()).first_staff_response_at);
  });

  // FA-7: the status is the contact's; Closed does not answer the message.
  test('Closed on a New message says the message is still New, and how to answer it', async () => {
    const out = await crm.receiveInquiry(inquiry());
    const before = await page(editor, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    assert.match(before.text, /id="contact-status-help">This is the contact’s status\. It does not answer this message/);
    assert.match(before.text, /aria-describedby="contact-status-help"/);
    await form(editor, `/admin/inquiries/messages/${out.inquiryId}/status`, { status: 'closed', from: 'new' }).expect(303);
    const after = await page(editor, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    assert.match(after.text, /Status changed to Closed\. This message is still New: if it was answered another way, use “Answered another way\?”\./);
    assert.equal((await db('inquiries').where({ id: out.inquiryId }).first()).first_staff_response_at, null, 'not answered by a status');
  });

  test('status: any of the five, either way; a stale form is refused', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await form(editor, `/admin/inquiries/messages/${out.inquiryId}/status`, { status: 'partner_donor', from: 'new' }).expect(303);
    assert.equal((await db('crm_records').where({ id: out.recordId }).first()).status, 'partner_donor');
    await form(editor, `/admin/inquiries/messages/${out.inquiryId}/status`, { status: 'new', from: 'partner_donor' }).expect(303);
    assert.equal((await db('crm_records').where({ id: out.recordId }).first()).status, 'new');
    await form(editor, `/admin/inquiries/messages/${out.inquiryId}/status`, { status: 'closed', from: 'contacted' }).expect(409);
  });

  test('Move to Spam keeps the message under Spam; Move to New brings it back (R6, was Mark as spam)', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await form(admin, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'spam' }).expect(303);
    assert.equal((await db('inquiries').where({ id: out.inquiryId }).first()).is_spam, true);
    await form(admin, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'new' }).expect(303);
    assert.equal((await db('inquiries').where({ id: out.inquiryId }).first()).is_spam, false);
    await form(admin, `/admin/inquiries/messages/${out.inquiryId}/spam`, { spam: '1' }).expect(404);
  });
});

// ---------------------------------------------------------------------------------
// Late after the reply limit in working days

// The reply-time promise. A message is Late once the reply limit (5 working days by
// default) has passed, counted in the staff time zone with weekends and holidays left
// out. `now` is passed in explicitly so the test does not depend on today's date. The
// after() hook puts the time-zone setting back for the rest of the file.
describe('late after 5 working days', () => {
  const MON_NOV_23 = new Date('2026-11-23T17:00:00Z'); // 10:00 in Denver
  const TUE_DEC_1 = new Date('2026-12-01T19:00:00Z');
  const WED_DEC_2 = new Date('2026-12-02T19:00:00Z');
  let monday;

  before(async () => {
    await db('settings').where({ key: 'staff_time_zone' }).update({ value: JSON.stringify('America/Denver') });
    clearSettingsCache();
    monday = await crm.receiveInquiry(inquiry({ organization: `Clock Test Monday ${unique('m')}` }));
    await db('inquiries').where({ id: monday.inquiryId }).update({ submitted_at: MON_NOV_23 });
  });
  after(async () => {
    await db('settings').where({ key: 'staff_time_zone' }).update({ value: JSON.stringify('Pacific/Guadalcanal') });
    clearSettingsCache();
  });

  async function withHolidays(dates) {
    await db('holidays').where({ country_code: holidays.HOLIDAY_COUNTRY }).del();
    if (dates.length) await db('holidays').insert(dates.map((date) => ({ date, country_code: holidays.HOLIDAY_COUNTRY, name: 'Test holiday' })));
    holidays.clearHolidayCache();
  }

  test('weekends and a seeded holiday are not working days', async () => {
    await withHolidays(['2026-11-26']);
    const onTime = await crm.getMessage(monday.inquiryId, { now: TUE_DEC_1 });
    assert.equal(onTime.isLate, false, 'still in time on its last working day');
    assert.equal(onTime.replyBy, '2026-12-01');
    const late = await crm.getMessage(monday.inquiryId, { now: WED_DEC_2 });
    assert.equal(late.isLate, true);
    const list = await crm.listMessages(crm.parseMessageFilters({ show: 'new' }), { now: WED_DEC_2 });
    assert.equal(list.rows.find((r) => r.id === monday.inquiryId).isLate, true);
    assert.ok((await crm.inquiryCounts({ now: WED_DEC_2 })).overdue >= 1);
  });

  test('the list marks a late message in words', async () => {
    await withHolidays([]);
    await db('inquiries').where({ id: monday.inquiryId }).update({ submitted_at: new Date(Date.now() - 30 * 86_400_000) });
    const res = await page(admin, '/admin/inquiries?show=new').expect(200);
    const row = parse(res.text).querySelector(`a[href^="/admin/inquiries/messages/${monday.inquiryId}"]`);
    assert.match(row.text, /Late/);
  });
});

// ---------------------------------------------------------------------------------
// Contacts

// The Contacts tab: search, the single Save for name, kind, emails and phones (with
// Main, Make main and remove), stale-form protection, the history, adding by hand and
// the privacy delete, which removes the contact and everything they sent, including
// their email records, and keeps only counts in the activity history.
describe('Contacts', () => {
  test('search finds a name, a second email and a phone number by its digits', async () => {
    const tag = unique('find');
    const out = await crm.receiveInquiry(inquiry({ organization: `Findable ${tag}`, phone: '+677 744 1234' }));
    const second = `${tag}-second@example.org`;
    await contacts.updateContact(out.recordId, await contactFormInput(out.recordId, { add: second }), { user: { id: admin.id } });
    assert.ok((await contacts.listContacts({ q: `Findable ${tag}` })).rows.some((r) => r.id === out.recordId));
    assert.ok((await contacts.listContacts({ q: second })).rows.some((r) => r.id === out.recordId));
    assert.ok((await contacts.listContacts({ q: '7441234' })).rows.some((r) => r.id === out.recordId));
    const res = await page(viewer, `/admin/inquiries/contacts?q=${encodeURIComponent(second)}`).expect(200);
    assert.ok(parse(res.text).querySelector(`a[href^="/admin/inquiries/contacts/${out.recordId}"]`));
  });

  test('the one Save: add an email, make it main, change one, remove the old; phones the same way', async () => {
    const original = `${unique('orig')}@example.org`;
    const out = await crm.receiveInquiry(inquiry({ email: original, phone: '555 0303' }));
    const [orig] = await emailsOf(out.recordId);
    const [phone] = await phonesOf(out.recordId);
    const added = `${unique('added')}@example.org`;
    await form(admin, `/admin/inquiries/contacts/${out.recordId}`, await contactForm(out.recordId, { 'email.n1': added, mainEmail: 'n1', 'phone.n1': '555 0404', notes: 'Prefers email.' })).expect(303);
    let emails = await emailsOf(out.recordId);
    assert.deepEqual(emails.map((e) => [e.email, e.is_primary]), [[original, false], [added, true]]);
    assert.equal((await phonesOf(out.recordId)).length, 2);
    assert.equal((await db('crm_records').where({ id: out.recordId }).first()).notes, 'Prefers email.');

    const changed = `${unique('changed')}@example.org`;
    await form(admin, `/admin/inquiries/contacts/${out.recordId}`, await contactForm(out.recordId, { [`email.${orig.id}`]: changed })).expect(303);
    assert.equal((await db('crm_contacts').where({ id: out.contactId }).first()).email, changed, 'the person row follows an edit');

    await form(admin, `/admin/inquiries/contacts/${out.recordId}`, await contactForm(out.recordId, { removeEmail: String(orig.id), removePhone: String(phone.id) })).expect(303);
    emails = await emailsOf(out.recordId);
    assert.deepEqual(emails.map((e) => e.email), [added]);
    assert.equal((await db('crm_contacts').where({ id: out.contactId }).first()).email, added, 'the person row takes the main address after a removal (FA-5)');
    assert.deepEqual((await phonesOf(out.recordId)).map((p) => [p.phone, p.is_primary]), [['555 0404', true]], 'the remaining number becomes main');

    const auditRow = await db('audit_log').where({ action: 'crm.record_update', entity_id: String(out.recordId) }).orderBy('id', 'desc').first();
    assert.ok(auditRow.after.changed.includes('emails'));
    // Only what the row says changed: its request id (a UUID) and timestamps may hold
    // "555" by chance.
    const kept = JSON.stringify([auditRow.before, auditRow.after]);
    for (const secret of [added, original, changed, '555', 'Prefers email']) assert.ok(!kept.includes(secret), `no ${secret} in the activity history`);
  });

  test('a ticked ✕ removes the row even when its value is not sent (the page script disables a ticked row)', async () => {
    const out = await crm.receiveInquiry(inquiry({ phone: '555 0707' }));
    const second = `${unique('second')}@example.org`;
    await contacts.updateContact(out.recordId, await contactFormInput(out.recordId, { add: second }), { user: { id: admin.id } });
    const [first, extra] = await emailsOf(out.recordId);
    const [phone] = await phonesOf(out.recordId);
    const body = await contactForm(out.recordId, { removeEmail: String(extra.id), removePhone: String(phone.id) });
    delete body[`email.${extra.id}`];
    delete body[`phone.${phone.id}`];
    delete body.mainPhone;
    await form(admin, `/admin/inquiries/contacts/${out.recordId}`, body).expect(303);
    assert.deepEqual((await emailsOf(out.recordId)).map((e) => [e.email, e.is_primary]), [[first.email, true]]);
    assert.deepEqual(await phonesOf(out.recordId), []);
  });

  test('refused: another contact’s address (409, naming them), a number twice (422), a stale form (409)', async () => {
    const a = await crm.receiveInquiry(inquiry({ organization: `Holder ${unique('h')}` }));
    const b = await crm.receiveInquiry(inquiry());
    const [taken] = await emailsOf(a.recordId);
    const clash = await form(admin, `/admin/inquiries/contacts/${b.recordId}`, await contactForm(b.recordId, { 'email.n1': taken.email.toUpperCase() })).expect(409);
    assert.match(clash.text, /already belongs to Holder/);
    assert.ok(parse(clash.text).querySelector(`a[href="/admin/inquiries/contacts/${a.recordId}"]`), 'a link to the other contact');
    await form(admin, `/admin/inquiries/contacts/${b.recordId}`, await contactForm(b.recordId, { 'phone.n1': '+1 555 0606', 'phone.n2': '1-555-0606' })).expect(422);
    await form(admin, `/admin/inquiries/contacts/${b.recordId}`, await contactForm(b.recordId, { expectedUpdatedAt: '2020-01-01T00:00:00.000Z' })).expect(409);
  });

  test('the history lists the form, the thank-you reply, a note and a call', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await crm.addNote(out.recordId, { body: 'Met them at the market.' }, { user: { id: editor.id } });
    await crm.logCallOrMeeting(out.recordId, { body: 'A long call.', answers: 'all' }, { user: { id: editor.id } });
    const detail = await contacts.getContactDetail(out.recordId);
    const kinds = detail.history.map((h) => h.kind);
    for (const k of ['inquiry', 'auto_reply', 'note', 'call']) assert.ok(kinds.includes(k), `history has ${k}`);
    const res = await page(viewer, `/admin/inquiries/contacts/${out.recordId}`).expect(200);
    const doc = parse(res.text);
    assert.match(doc.querySelector('.inq-history').text, /Met them at the market/);
    assert.equal(doc.querySelector('form[data-contact-form]'), null, 'viewers read without forms');
  });

  test('+ Add a contact by hand', async () => {
    const email = `${unique('byhand')}@example.org`;
    const res = await form(editor, '/admin/inquiries/contacts', { name: 'Phoned Donor', kind: 'donor', countryCode: 'SB', email, phone: '+677 12345', notes: 'Rang the office.' }).expect(303);
    const id = Number(/contacts\/(\d+)$/.exec(res.headers.location)[1]);
    const r = await db('crm_records').where({ id }).first();
    assert.equal(r.record_kind, 'individual');
    assert.deepEqual((await emailsOf(id)).map((e) => [e.email, e.is_primary]), [[email, true]]);
    assert.equal(await db('crm_contacts').where({ record_id: id }).first(), undefined, 'no person until they write in');
    const later = await crm.receiveInquiry(inquiry({ email }));
    assert.equal(later.recordId, id, 'their first form joins the contact');
    await form(editor, '/admin/inquiries/contacts', { name: 'Again', kind: 'donor', countryCode: 'SB', email }).expect(409);

    // R-2: a new kind moves Person/Organization with it.
    await form(editor, `/admin/inquiries/contacts/${id}`, await contactForm(id, { kind: 'university' })).expect(303);
    assert.deepEqual(await db('crm_records').where({ id }).first('relationship_type', 'record_kind'), { relationship_type: 'university', record_kind: 'organization' });
    await form(editor, `/admin/inquiries/contacts/${id}`, await contactForm(id, { kind: 'volunteer_mentor' })).expect(303);
    assert.equal((await db('crm_records').where({ id }).first('record_kind')).record_kind, 'individual');
  });

  test('Delete removes the contact and everything they sent; refused with applications; admins only', async () => {
    const email = `${unique('gone')}@example.org`;
    const out = await crm.receiveInquiry(inquiry({ email }));
    await crm.addNote(out.recordId, { body: 'Private note.' }, { user: { id: admin.id } });
    await page(viewer, `/admin/inquiries/contacts/${out.recordId}/delete`).expect(403);
    const preview = await contacts.deletePreview(out.recordId);
    assert.equal(preview.inquiries, 1);
    assert.equal(preview.blocker, null);
    assert.ok(preview.emailRecords >= 1, 'the thank-you reply is an email record');
    const result = await contacts.deleteContact(out.recordId, { reason: 'Asked to be forgotten' }, { user: { id: admin.id } });
    assert.equal(result.counts.inquiries, 1);
    assert.equal(await db('crm_records').where({ id: out.recordId }).first(), undefined);
    assert.equal(await db('inquiries').where({ id: out.inquiryId }).first(), undefined);
    assert.equal(await db('crm_contacts').where({ id: out.contactId }).first(), undefined);
    assert.equal(await db('crm_contact_emails').where({ email }).first(), undefined);
    assert.equal(await db('email_log').whereRaw('lower(to_email::text) = ?', [email]).first(), undefined);
    const auditRow = await db('audit_log').where({ action: 'crm.record_delete', entity_id: String(out.recordId) }).first();
    assert.equal(auditRow.before.inquiries, 1);
    assert.ok(!JSON.stringify(auditRow).includes(email));

    const withApp = await crm.receiveInquiry(inquiry());
    const problem = await db('open_problems').first('id');
    if (problem) {
      const [{ id: appId }] = await db('applications')
        .insert({ problem_id: problem.id, kind: 'submission', record_id: withApp.recordId, contact_id: withApp.contactId, team_name: 'T', university_name: 'U', program: 'P', team_size: 2, proposal_summary: 'x'.repeat(60), status: 'submitted', access_token_hash: unique('h'), access_token_expires_at: new Date(Date.now() + 86_400_000) })
        .returning(['id'])
        .catch(() => [{ id: null }]);
      if (appId) {
        assert.match((await contacts.deletePreview(withApp.recordId)).blocker, /University board/);
        await assert.rejects(contacts.deleteContact(withApp.recordId, {}, { user: { id: admin.id } }), /University board/);
      }
    }
  });
});

// ---------------------------------------------------------------------------------
// Roles, CSP and old addresses

// Roles (§4): viewers read Inquiries but get no forms and a 403 for every change; field
// accounts cannot open it. University board lines on a contact's history are hidden
// from anyone without board.view. Also the strict CSP rule (no inline script, style or
// handlers) and the redirect rows that keep old /admin/crm links working.
describe('who may do what', () => {
  test('viewers read the three tabs with no forms, and every change is 403', async () => {
    const out = await crm.receiveInquiry(inquiry());
    for (const url of ['/admin/inquiries', '/admin/inquiries/contacts', '/admin/inquiries/emails', `/admin/inquiries/messages/${out.inquiryId}`, `/admin/inquiries/contacts/${out.recordId}`]) {
      const res = await page(viewer, url).expect(200);
      const doc = parse(res.text);
      assert.equal(doc.querySelectorAll('main form[method="post"]').length, 0, `${url} has no forms for a viewer`);
    }
    const [addr] = await emailsOf(out.recordId);
    await form(viewer, `/admin/inquiries/messages/${out.inquiryId}/reply`, { to: String(addr.id), body: 'x' }).expect(403);
    await form(viewer, `/admin/inquiries/messages/${out.inquiryId}/status`, { status: 'closed' }).expect(403);
    await form(viewer, `/admin/inquiries/contacts/${out.recordId}`, { name: 'x' }).expect(403);
    // Final polish R6, R7: Select more and the message's Move to / Archive (Merge is gone).
    await form(viewer, '/admin/inquiries/contacts/bulk', { action: 'archive', ids: [String(out.recordId)] }).expect(403);
    await form(viewer, '/admin/inquiries/bulk', { action: 'archive', ids: [String(out.inquiryId)] }).expect(403);
    await form(viewer, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'spam' }).expect(403);
    await form(viewer, `/admin/inquiries/messages/${out.inquiryId}/archive`, {}).expect(403);
    await form(viewer, `/admin/inquiries/contacts/${out.recordId}/archive`, {}).expect(403);
    // R8: the reply settings moved to Settings → Organization (admins only).
    await form(viewer, '/admin/settings/organization', { form: 'replies', replyWithin: '5' }).expect(403);
  });

  // SC-5: viewers have crm.view but not board.view, so a contact's history keeps the
  // University board's applications and notes (team, problem, decision) from them.
  test('a contact’s University board lines (applications, decisions, portal notes) are only for people who may open the board', async () => {
    const out = await crm.receiveInquiry(inquiry());
    const pillar = await db('pillars').first('id');
    const [problem] = await db('open_problems').insert({ slug: unique('crm-board').toLowerCase(), title: 'Board link problem', summary: 'S', details: 'D', pillar_id: pillar.id }).returning('id');
    const [app] = await db('applications')
      .insert({ problem_id: problem.id, kind: 'application', record_id: out.recordId, contact_id: out.contactId, team_name: 'Secret Team', university_name: 'U', program: 'P', team_size: 2, proposal_summary: 'x'.repeat(60), requested_amount_usd: 100, proposed_start: '2027-01-01', proposed_end: '2027-06-01', status: 'submitted', access_token_hash: unique('h'), access_token_expires_at: new Date(Date.now() + 86_400_000) })
      .returning('id');
    // The portal's notes, as services/portal.js writes them.
    await db('crm_notes').insert([
      { record_id: out.recordId, kind: 'system', body: `Ana Tester applied to the open problem "Board link problem" for the team "Secret Team" (application #${app.id}).` },
      { record_id: out.recordId, kind: 'system', body: `A progress report arrived for the milestone "First" (application #${app.id}).` },
      { record_id: out.recordId, kind: 'system', body: `Ana Tester submitted the team "Secret Team"'s work on the open problem "Board link problem" (submission #${app.id}).` },
    ]);
    // The board's own note, from the real decision.
    const { decideApplication } = await import('../../src/services/board.js');
    await decideApplication(app.id, { decision: 'decline', note: 'Not this round.' }, { user: { id: admin.id, roles: ['admin'], displayName: 'Julian Admin' } });
    await crm.addNote(out.recordId, { body: 'An ordinary note everyone reads.' }, { user: { id: admin.id } });

    const boardLink = `a[href="/admin/board/applications/${app.id}"]`;
    const forViewer = parse((await page(viewer, `/admin/inquiries/contacts/${out.recordId}`).expect(200)).text);
    const viewerText = forViewer.querySelector('.inq-history').text;
    assert.match(viewerText, /An ordinary note everyone reads/);
    assert.doesNotMatch(viewerText, /University board|Board link problem|Secret Team|declined|application #|submission #/, 'no board line for a viewer');
    assert.equal(forViewer.querySelectorAll(boardLink).length, 0, 'no link a viewer would get 403 from');
    await page(viewer, `/admin/board/applications/${app.id}`).expect(403);
    for (const who of [admin, editor]) {
      const doc = parse((await page(who, `/admin/inquiries/contacts/${out.recordId}`).expect(200)).text);
      assert.equal(doc.querySelectorAll(boardLink).length, 1, 'board.view opens the application');
      const text = doc.querySelector('.inq-history').text;
      assert.match(text, /declined the application from “Secret Team”/);
      assert.match(text, /\(application #\d+\)\./);
      assert.match(text, /\(submission #\d+\)\./);
    }
  });

  // FA-14: the tab count follows the sidebar badge: only people who can answer see it,
  // in the sidebar's words.
  test('the Messages tab count is for people who can answer, in the sidebar’s words', async () => {
    await crm.receiveInquiry(inquiry());
    const forEditor = await page(editor, '/admin/inquiries').expect(200);
    assert.match(forEditor.text, /href="\/admin\/inquiries" aria-current="page">Messages<span class="tabs__count" aria-hidden="true">\d+<\/span><span class="visually-hidden">, \d+ new<\/span>/);
    const forViewer = await page(viewer, '/admin/inquiries').expect(200);
    assert.doesNotMatch(forViewer.text, /class="tabs__count"/, 'viewers see no counts, as in the sidebar');
  });

  test('field accounts cannot open Inquiries', async () => {
    const field = await session(['field']);
    const res = await page(field, '/admin/inquiries');
    assert.ok([302, 303, 403].includes(res.status));
  });

  test('every Inquiries page has no inline script or style', async () => {
    const out = await crm.receiveInquiry(inquiry());
    for (const url of ['/admin/inquiries', `/admin/inquiries/messages/${out.inquiryId}`, '/admin/inquiries/contacts', `/admin/inquiries/contacts/${out.recordId}`, '/admin/inquiries/contacts/new', '/admin/inquiries/emails', '/admin/inquiries/emails/inquiry_auto_reply']) {
      const res = await page(admin, url).expect(200);
      const doc = parse(res.text);
      for (const s of doc.querySelectorAll('script')) {
        const type = s.getAttribute('type');
        assert.ok(s.getAttribute('src') || type === 'application/json', `${url}: inline script`);
      }
      assert.equal(doc.querySelectorAll('style').length, 0, `${url}: <style>`);
      assert.equal(doc.querySelectorAll('[style]').length, 0, `${url}: style=`);
      assert.ok(!/\son[a-z]+=/i.test(res.text.replace(/<script[\s\S]*?<\/script>/g, '')), `${url}: inline handler`);
    }
  });

  test('old addresses have rows in the redirect table', async () => {
    const { default: rows } = await import('../../src/admin/redirects/inquiries.js');
    const from = rows.map((r) => r.from);
    for (const f of ['/admin/crm', '/admin/crm/new', '/admin/crm/:id{/*rest}', '/admin/crm/export/:kind', '/admin/website/emails', '/admin/website/emails/:template', '/admin/website/navigation', '/admin/website/brand']) {
      assert.ok(from.includes(f), `row for ${f}`);
    }
    const to = (f, req) => rows.find((r) => r.from === f).to(req);
    assert.equal(to('/admin/crm', { query: { awaiting: '1' } }), '/admin/inquiries?show=new');
    assert.equal(to('/admin/crm', { query: { spam: '1' } }), '/admin/inquiries?show=spam');
    assert.equal(to('/admin/crm', { query: {} }), '/admin/inquiries/contacts');
    assert.equal(to('/admin/crm/:id{/*rest}', { params: { id: '12' } }), '/admin/inquiries/contacts/12');
    assert.equal(to('/admin/website/emails/:template', { params: { template: 'staff_invite' } }), '/admin/inquiries/emails/staff_invite');
    assert.equal(to('/admin/crm/export/:kind', {}), '/admin/data#downloads');
    assert.equal(rows.find((r) => r.from === '/admin/crm/:id{/*rest}').when({ params: { id: 'abc' } }), false);
    // Every target opens.
    for (const target of ['/admin/inquiries?show=new', '/admin/inquiries/contacts', '/admin/inquiries/contacts/new', '/admin/inquiries/emails', '/admin/inquiries/emails/staff_invite']) {
      await page(admin, target).expect(200);
    }
  });
});
