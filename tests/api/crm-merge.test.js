// Merging two contacts (brief 2.5, §5.3 "contact merge"): staff tick two contacts and
// press Merge, choose whose name stays and which email is main, and everything from both
// (people, inquiries with their replies, applications, notes, every email and phone)
// ends up on one contact, in one transaction through srca_crm_merge.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const crm = await import('../../src/services/crm.js');
const contacts = await import('../../src/services/crm-contacts.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles, { displayName: `Merge ${roles[0]} ${++seq}` });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

function inquiry(over = {}) {
  seq += 1;
  return {
    type: 'funder',
    name: 'Mia Merge',
    email: `${unique('m')}@example.org`,
    countryCode: 'US',
    region: 'UT',
    organization: `Merge Org ${seq}`,
    role: 'Director',
    pillarKeys: ['education'],
    supportKeys: ['funding'],
    message: `About funding (${seq}).`,
    consent: true,
    sourcePage: '/get-involved',
    ...over,
  };
}

let admin;
let viewer;
before(async () => {
  await resetRateLimits();
  admin = await session(['admin']);
  viewer = await session(['viewer']);
});

const emailsOf = (id) => db('crm_contact_emails').where({ record_id: id }).orderBy('id').select('id', 'email', 'is_primary');

describe('mergeContacts', () => {
  test('everything ends up on the kept contact: people, inquiries, notes, emails (chosen main), phones once', async () => {
    const a = await crm.receiveInquiry(inquiry({ organization: 'Example Family Foundation', phone: '+677 555 1000' }));
    const b = await crm.receiveInquiry(inquiry({ organization: 'EXAMPLE FAMILY FOUNDATION', phone: '677-555-1000', name: 'Trustee' }));
    await db('crm_contact_phones').insert({ record_id: b.recordId, phone: '+677 999 2222', is_primary: false });
    await crm.addNote(b.recordId, { body: 'A note on the other one.' }, { user: { id: admin.id } });
    await db('crm_records').where({ id: a.recordId }).update({ notes: 'Kept notes.' });
    await db('crm_records').where({ id: b.recordId }).update({ notes: 'Other notes.', status: 'contacted' });
    await db('email_log').insert({ to_email: 'someone@example.org', template_key: 'crm_reply', subject: 's', status: 'logged', related_type: 'crm_record', related_id: String(b.recordId) });
    const [trusteeEmail] = await emailsOf(b.recordId);

    const preview = await contacts.mergePreview([a.recordId, b.recordId]);
    assert.equal(preview.contacts.length, 2);
    assert.equal(preview.inquiryTotal, 2);
    assert.equal(preview.emails.length, 2);

    const out = await contacts.mergeContacts({ keepId: a.recordId, otherId: b.recordId, mainEmailId: trusteeEmail.id }, { user: { id: admin.id } });
    assert.equal(out.keepId, a.recordId);
    assert.equal(out.inquiries, 1);
    assert.equal(out.emails, 1);
    assert.equal(out.phonesAlreadyThere, 1);

    assert.equal(await db('crm_records').where({ id: b.recordId }).first(), undefined, 'the other contact is gone');
    const kept = await db('crm_records').where({ id: a.recordId }).first();
    assert.equal(kept.display_name, 'Example Family Foundation', 'the kept name');
    assert.equal(kept.status, 'new', 'the kept status');
    assert.match(kept.notes, /Kept notes\.\s+Other notes\./, 'notes joined');
    assert.equal((await db('inquiries').where({ record_id: a.recordId })).length, 2);
    assert.equal((await db('crm_contacts').where({ record_id: a.recordId })).length, 2);
    assert.equal((await db('crm_contacts').where({ record_id: a.recordId, is_primary: true })).length, 1, 'one main person');
    const emails = await emailsOf(a.recordId);
    assert.equal(emails.length, 2);
    assert.deepEqual(emails.filter((e) => e.is_primary).map((e) => e.id), [trusteeEmail.id], 'the chosen main email, and only one');
    const phones = await db('crm_contact_phones').where({ record_id: a.recordId }).select('phone', 'is_primary');
    assert.equal(phones.length, 2, 'the shared number once, plus the other one');
    assert.equal(phones.filter((p) => p.is_primary).length, 1);
    assert.equal(phones.find((p) => p.is_primary).phone, '+677 555 1000', 'the kept contact’s main phone stays main');
    assert.ok(await db('crm_notes').where({ record_id: a.recordId, body: 'A note on the other one.' }).first(), 'notes moved');
    assert.ok(await db('email_log').where({ related_type: 'crm_record', related_id: String(a.recordId) }).first(), 'email records re-pointed');
    const note = await db('crm_notes').where({ record_id: a.recordId, kind: 'system' }).orderBy('id', 'desc').first();
    assert.match(note.body, /merged “EXAMPLE FAMILY FOUNDATION” into this contact/);
    const auditRow = await db('audit_log').where({ action: 'crm.merge', entity_id: String(a.recordId) }).first();
    assert.equal(auditRow.before.mergedRecordId, b.recordId);
    assert.ok(!JSON.stringify(auditRow).includes('EXAMPLE FAMILY'), 'no names in the activity history');

    // A later form from the merged contact's address lands on the kept one.
    const again = await crm.receiveInquiry(inquiry({ email: trusteeEmail.email }));
    assert.equal(again.recordId, a.recordId);
  });

  test('the example flag stays only when both were examples', async () => {
    const a = await crm.receiveInquiry(inquiry({ isExample: true }));
    const b = await crm.receiveInquiry(inquiry());
    await contacts.mergeContacts({ keepId: a.recordId, otherId: b.recordId }, { user: { id: admin.id } });
    assert.equal((await db('crm_records').where({ id: a.recordId }).first()).is_example, false);
  });

  test('refused: the same contact twice (422), an unknown contact (404), a main email from a third contact (422)', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    const c = await crm.receiveInquiry(inquiry());
    await assert.rejects(contacts.mergeContacts({ keepId: a.recordId, otherId: a.recordId }), (err) => err.status === 422);
    await assert.rejects(contacts.mergeContacts({ keepId: a.recordId, otherId: 999999999 }), (err) => err.status === 404);
    const [third] = await emailsOf(c.recordId);
    await assert.rejects(contacts.mergeContacts({ keepId: a.recordId, otherId: b.recordId, mainEmailId: third.id }), (err) => err.status === 422 && err.details.field === 'mainEmail');
    assert.ok(await db('crm_records').where({ id: b.recordId }).first(), 'nothing merged');
  });

  test('an edit of a merged contact answers 404 "may have been merged"', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    await contacts.mergeContacts({ keepId: a.recordId, otherId: b.recordId }, { user: { id: admin.id } });
    await assert.rejects(crm.addNote(b.recordId, { body: 'Too late.' }, { user: { id: admin.id } }), (err) => err.status === 404 && /merged/.test(err.message));
  });

  test('guard: every foreign key into crm_records is one the merge function moves', async () => {
    const { rows } = await db.raw(`
      select c.conrelid::regclass::text as tbl, a.attname as col
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.contype = 'f' and c.confrelid = 'crm_records'::regclass and cardinality(c.conkey) = 1
       order by 1, 2`);
    const found = rows.map((r) => `${r.tbl}.${r.col}`).sort();
    assert.deepEqual(found, [
      'applications.record_id',
      'crm_contact_emails.record_id',
      'crm_contact_phones.record_id',
      'crm_contacts.record_id',
      'crm_notes.record_id',
      'inquiries.possible_duplicate_record_id',
      'inquiries.record_id',
    ].sort(), 'a new table pointing at contacts must be added to srca_crm_merge and here');
  });
});

describe('the merge screen', () => {
  test('tick two, see "Merge these two?", choose the name and main email, Merge', async () => {
    const a = await crm.receiveInquiry(inquiry({ organization: `Pick Me ${unique('p')}` }));
    const b = await crm.receiveInquiry(inquiry({ organization: `Other ${unique('o')}` }));
    const panel = await request.get(`/admin/inquiries/contacts/merge?ids=${a.recordId}&ids=${b.recordId}`).set('Cookie', admin.cookie).expect(200);
    const doc = parse(panel.text);
    assert.match(doc.querySelector('#contact-detail').text, /Merge these two\?/);
    assert.equal(doc.querySelectorAll('input[name="keep"]').length, 2);
    assert.equal(doc.querySelectorAll('#merge-main option').length, 2);
    const [bEmail] = await emailsOf(b.recordId);
    const res = await form(admin, '/admin/inquiries/contacts/merge', { ids: [String(a.recordId), String(b.recordId)], keep: String(b.recordId), mainEmail: String(bEmail.id) }).expect(303);
    assert.equal(res.headers.location, `/admin/inquiries/contacts/${b.recordId}`);
    assert.equal(await db('crm_records').where({ id: a.recordId }).first(), undefined, 'the one whose name was not kept is merged in');
    assert.equal((await db('inquiries').where({ record_id: b.recordId })).length, 2);
  });

  test('the name kept must be one of the two contacts on the panel (a third is refused, nothing moves)', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    const c = await crm.receiveInquiry(inquiry());
    const res = await form(admin, '/admin/inquiries/contacts/merge', { ids: [String(a.recordId), String(b.recordId)], keep: String(c.recordId) }).expect(422);
    assert.match(parse(res.text).querySelector('[data-form-errors]').text, /whose name to keep/);
    for (const id of [a.recordId, b.recordId, c.recordId]) assert.ok(await db('crm_records').where({ id }).first(), `contact ${id} is still there`);
    assert.equal((await db('inquiries').where({ record_id: c.recordId })).length, 1);
  });

  test('ticking one contact sends you back with "Tick two contacts"', async () => {
    const a = await crm.receiveInquiry(inquiry());
    await request.get(`/admin/inquiries/contacts/merge?ids=${a.recordId}`).set('Cookie', admin.cookie).expect(303).expect('Location', '/admin/inquiries/contacts');
  });

  test('viewers cannot merge', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    await form(viewer, '/admin/inquiries/contacts/merge', { ids: [String(a.recordId), String(b.recordId)], keep: String(a.recordId) }).expect(403);
    await request.get(`/admin/inquiries/contacts/merge?ids=${a.recordId}&ids=${b.recordId}`).set('Cookie', viewer.cookie).expect(403);
  });
});
