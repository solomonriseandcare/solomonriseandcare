// Inquiries: regressions from the overnight sweep (area "inbox").
//   - the contact's one Save: numbers moved between a contact's phone rows (a swap, or
//     a→b while b→c) are kept, not a 500 from the per-contact digits index, and each
//     person row follows its own row's number; a number the contact already holds on
//     a row the form did not post is a 422, not a 500;
//   - Messages and Contacts: a page past the last one shows the last one, with its
//     pager (Select more returns to the page it was on, which it may have emptied);
//   - the "+ Add" row templates name their input "(new)", not "… 1";
//   - the Reply box with one address has no <label for> pointing at a paragraph;
//   - a refused Move redraws the Reply box still on the address the message came from.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const crm = await import('../../src/services/crm.js');
const contacts = await import('../../src/services/crm-contacts.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { setEmailTransportForTests } = await import('../../src/services/email.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}`;

async function session(roles, displayName = `Sweep ${roles.join(' ')} ${++seq}`) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, displayName };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let rangeId;
function inquiry(over = {}) {
  seq += 1;
  return {
    type: 'funder',
    name: 'Sweep Tester',
    email: `${unique('sweep')}@example.org`,
    countryCode: 'US',
    region: 'UT',
    organization: `Sweep Foundation ${seq}`,
    role: 'Program officer',
    pillarKeys: ['education'],
    supportKeys: ['funding'],
    givingRangeId: rangeId,
    message: `A question for the sweep (${seq}).`,
    consent: true,
    sourcePage: '/get-involved',
    ...over,
  };
}

let admin;
before(async () => {
  await resetRateLimits();
  [{ id: rangeId }] = await db('giving_ranges').orderBy('sort_order').limit(1).select('id');
  admin = await session(['admin'], 'Sweep Admin');
});
after(() => setEmailTransportForTests());

const emailsOf = (recordId) => db('crm_contact_emails').where({ record_id: recordId }).orderBy('id').select('id', 'email', 'is_primary');
const phonesOf = (recordId) => db('crm_contact_phones').where({ record_id: recordId }).orderBy('id').select('id', 'phone', 'is_primary');

/** updateContact input with every current row kept; `phones` replaces the phone rows. */
async function contactInput(recordId, { phones, addEmail } = {}) {
  const r = await db('crm_records').where({ id: recordId }).first();
  const emails = (await emailsOf(recordId)).map((e) => ({ key: String(e.id), value: e.email, remove: false }));
  if (addEmail) emails.push({ key: 'n1', value: addEmail, remove: false });
  const current = (await phonesOf(recordId)).map((p) => ({ key: String(p.id), value: p.phone, remove: false }));
  return { name: r.display_name, kind: r.relationship_type, status: r.status, notes: r.notes ?? '', emails, mainEmail: null, phones: phones ?? current, mainPhone: null };
}

// ---------------------------------------------------------------------------------
// Phones moved between a contact's rows in one Save

describe('the contact Save: numbers moved between phone rows', () => {
  /** A contact with two numbers, two person rows each holding one of them. */
  async function twoPhones(one, two) {
    const out = await crm.receiveInquiry(inquiry({ phone: one }));
    const input = await contactInput(out.recordId);
    input.phones.push({ key: 'n1', value: two, remove: false });
    await contacts.updateContact(out.recordId, input, { user: { id: admin.id } });
    const [second] = await db('crm_contacts').insert({ record_id: out.recordId, name: 'Second Person', phone: two }).returning('id');
    return { ...out, secondPersonId: second.id ?? second };
  }

  test('two numbers swapped are kept, each person follows their own row', async () => {
    const c = await twoPhones('111 111', '222 222');
    const before = await phonesOf(c.recordId);
    assert.deepEqual(before.map((p) => p.phone), ['111 111', '222 222']);
    const phones = before.map((p) => ({ key: String(p.id), value: p.phone === '111 111' ? '222 222' : '111 111', remove: false }));
    const out = await contacts.updateContact(c.recordId, await contactInput(c.recordId, { phones }), { user: { id: admin.id } });
    assert.ok(out.changed.includes('phones'));
    assert.deepEqual(
      (await phonesOf(c.recordId)).map((p) => [p.id, p.phone]),
      before.map((p) => [p.id, p.phone === '111 111' ? '222 222' : '111 111']),
      'each row now holds the other number',
    );
    assert.equal((await db('crm_contacts').where({ id: c.contactId }).first()).phone, '222 222', 'the first person follows the first row');
    assert.equal((await db('crm_contacts').where({ id: c.secondPersonId }).first()).phone, '111 111', 'the second person follows the second row');
  });

  test('a chain (a→b while b→c) is kept', async () => {
    const c = await twoPhones('111 111', '222 222');
    const before = await phonesOf(c.recordId);
    const phones = before.map((p) => ({ key: String(p.id), value: p.phone === '111 111' ? '222 222' : '333 333', remove: false }));
    await contacts.updateContact(c.recordId, await contactInput(c.recordId, { phones }), { user: { id: admin.id } });
    assert.deepEqual((await phonesOf(c.recordId)).map((p) => p.phone), ['222 222', '333 333']);
    assert.equal((await db('crm_contacts').where({ id: c.contactId }).first()).phone, '222 222');
    assert.equal((await db('crm_contacts').where({ id: c.secondPersonId }).first()).phone, '333 333');
  });

  test('the swap through the page answers 303, not a 500', async () => {
    const c = await twoPhones('+677 444 0001', '+677 444 0002');
    const r = await db('crm_records').where({ id: c.recordId }).first();
    const body = { name: r.display_name, kind: r.relationship_type, status: r.status, notes: r.notes ?? '', expectedUpdatedAt: new Date(r.updated_at).toISOString() };
    for (const e of await emailsOf(c.recordId)) body[`email.${e.id}`] = e.email;
    for (const p of await phonesOf(c.recordId)) body[`phone.${p.id}`] = p.phone.endsWith('1') ? '+677 444 0002' : '+677 444 0001';
    await form(admin, `/admin/inquiries/contacts/${c.recordId}`, body).expect(303);
    assert.deepEqual((await phonesOf(c.recordId)).map((p) => p.phone), ['+677 444 0002', '+677 444 0001']);
  });

  test('a number the contact holds on a row the form left out is a 422, not a 500', async () => {
    const c = await twoPhones('555 1000', '555 2000');
    const [first] = await phonesOf(c.recordId);
    // Only the first row is posted, changed to the second row's number.
    const phones = [{ key: String(first.id), value: '555-2000', remove: false }];
    await assert.rejects(contacts.updateContact(c.recordId, await contactInput(c.recordId, { phones }), { user: { id: admin.id } }), (err) => {
      assert.equal(err.status, 422);
      assert.equal(err.code, 'duplicate');
      return true;
    });
    assert.deepEqual((await phonesOf(c.recordId)).map((p) => p.phone), ['555 1000', '555 2000'], 'nothing changed');
  });
});

// ---------------------------------------------------------------------------------
// A page past the last one

describe('Messages and Contacts: a page past the last one shows the last one', () => {
  before(async () => {
    // 51 New "Other" messages: two pages of that kind (no other test here uses it).
    for (let i = 0; i < 51; i += 1) await crm.receiveInquiry(inquiry({ type: 'other', organization: null, givingRangeId: null, pillarKeys: [], supportKeys: [] }));
  });

  test('listMessages clamps the page and draws the pager back', async () => {
    const list = await crm.listMessages(crm.parseMessageFilters({ show: 'new', kind: 'other', page: '3' }));
    assert.equal(list.pageCount, 2);
    assert.equal(list.page, 2, 'the last page');
    assert.equal(list.rows.length, 1);

    const res = await page(admin, '/admin/inquiries?show=new&kind=other&page=3').expect(200);
    const doc = parse(res.text);
    assert.doesNotMatch(doc.querySelector('.inq-list-col').text, /No new messages\./);
    assert.equal(doc.querySelectorAll('#inq-rows .inq-list__item').length, 1);
    const pager = doc.querySelector('.inq-pages');
    assert.ok(pager, 'the pager is drawn');
    assert.match(pager.text, /Page 2 of 2/);
    const newer = pager.querySelectorAll('a').find((a) => a.text.includes('Newer messages'));
    assert.ok(newer, 'a link back to the newer page');
    assert.match(newer.getAttribute('href'), /page=1\b|^\/admin\/inquiries\?show=new&kind=other$/);
  });

  test('after Select more empties the last page, its redirect still shows messages', async () => {
    const last = await crm.listMessages(crm.parseMessageFilters({ show: 'new', kind: 'other', page: '2' }));
    assert.equal(last.rows.length, 1);
    await crm.moveMessage(last.rows[0].id, 'replied', { user: { id: admin.id } });
    const res = await page(admin, '/admin/inquiries?show=new&kind=other&page=2').expect(200);
    const doc = parse(res.text);
    assert.doesNotMatch(doc.querySelector('.inq-list-col').text, /No new messages\./);
    assert.equal(doc.querySelectorAll('#inq-rows .inq-list__item').length, 50);
  });

  test('listContacts clamps the page too', async () => {
    const list = await contacts.listContacts({ page: 9999 });
    assert.ok(list.total > 0);
    assert.equal(list.page, list.pageCount);
    assert.ok(list.rows.length > 0, 'the last page has its contacts');
  });
});

// ---------------------------------------------------------------------------------
// The contact form's "+ Add" templates

describe('the "+ Add" row templates', () => {
  test('the email and phone templates name their input "(new)", not the first row’s number', async () => {
    const out = await crm.receiveInquiry(inquiry({ phone: '+677 555 7777' }));
    const res = await page(admin, `/admin/inquiries/contacts/${out.recordId}`).expect(200);
    const doc = parse(res.text);
    const emailTpl = doc.querySelector('#email-row-template');
    const phoneTpl = doc.querySelector('#phone-row-template');
    assert.ok(emailTpl && phoneTpl, 'both templates are drawn');
    assert.equal(emailTpl.querySelector('input.inq-row__value').getAttribute('aria-label'), 'Email (new)');
    assert.equal(phoneTpl.querySelector('input.inq-row__value').getAttribute('aria-label'), 'Phone number (new)');
    // The saved rows keep their numbers.
    const saved = doc.querySelectorAll('input.inq-row__value').filter((i) => !i.getAttribute('id').includes('__KEY__'));
    assert.ok(saved.some((i) => i.getAttribute('aria-label') === 'Email 1'));
    assert.ok(saved.some((i) => i.getAttribute('aria-label') === 'Phone number 1'));
  });
});

// ---------------------------------------------------------------------------------
// The Reply box

describe('the Reply box', () => {
  test('one address: no <label for="reply-to"> pointing at a paragraph; "To" is still shown', async () => {
    const out = await crm.receiveInquiry(inquiry());
    const res = await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    const doc = parse(res.text);
    const reply = doc.querySelector('form#reply');
    assert.ok(reply, 'the Reply form is drawn');
    const target = reply.querySelector('#reply-to');
    assert.equal(target.tagName, 'P', 'the single address is text');
    for (const label of doc.querySelectorAll('label[for]')) {
      const el = doc.querySelector(`#${label.getAttribute('for')}`);
      if (!el) continue;
      assert.ok(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'METER', 'OUTPUT', 'PROGRESS'].includes(el.tagName), `label for="${label.getAttribute('for')}" points at a ${el.tagName}`);
    }
    assert.ok(reply.querySelectorAll('.field__label').some((l) => l.text.trim() === 'To'), '"To" is still shown');
  });

  test('two addresses: the select is labelled "To"', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await contacts.updateContact(out.recordId, await contactInput(out.recordId, { addEmail: `${unique('second')}@example.org` }), { user: { id: admin.id } });
    const res = await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    const doc = parse(res.text);
    assert.equal(doc.querySelector('#reply-to').tagName, 'SELECT');
    assert.equal(doc.querySelector('label[for="reply-to"]').text.trim(), 'To');
  });

  test('a refused Move redraws the Reply box on the address the message came from', async () => {
    const main = `${unique('main')}@example.org`;
    const second = `${unique('second')}@example.org`;
    const first = await crm.receiveInquiry(inquiry({ email: main }));
    await contacts.updateContact(first.recordId, await contactInput(first.recordId, { addEmail: second }), { user: { id: admin.id } });
    const out = await crm.receiveInquiry(inquiry({ email: second, message: 'Written from the second address.' }));
    assert.equal(out.recordId, first.recordId);
    const secondRow = (await emailsOf(first.recordId)).find((e) => e.email === second);
    const selectedOf = (html) => parse(html).querySelector('#reply-to option[selected]')?.getAttribute('value') ?? null;

    const shown = await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200);
    assert.equal(selectedOf(shown.text), String(secondRow.id), 'a normal page starts on the second address');

    // The message is already New, so Move to New is refused and the page is redrawn.
    const refused = await form(admin, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'new' }).expect(422);
    assert.match(refused.text, /already under New/);
    assert.equal(selectedOf(refused.text), String(secondRow.id), 'the redraw keeps the address the message came from');
  });
});
