// The database function srca_crm_merge (brief 2.5, §5.3 "contact merge"). The screens'
// Merge was removed in the final polish (R7): no route, view or service calls it any
// more. The function stays in the database (migrations are additive; production may
// have used it), so these tests call it directly: everything from both contacts
// (people, inquiries with their replies, applications, notes, every email and phone)
// ends up on one contact in one statement, and the guard below keeps it complete.

// Set-up: one database (plain seed); an admin and a viewer session from
// signedInCookie(). Contacts are made through crm.receiveInquiry(), the public forms'
// own intake, then merged by calling the SQL function directly (merge() below).
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const crm = await import('../../src/services/crm.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

/** srca_crm_merge(keep, other, main email): what the screen used to run. */
async function merge(keepId, otherId, mainEmailId = null) {
  const { rows } = await db.raw('select srca_crm_merge(?::bigint, ?::bigint, ?::bigint) as result', [keepId, otherId, mainEmailId]);
  return rows[0].result;
}

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles, { displayName: `Merge ${roles[0]} ${++seq}` });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

// A complete public-form submission with a fresh email address.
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

// The function moves everything in one statement, so a failure part-way leaves both
// contacts as they were. Refusals use Postgres error codes (22023 invalid parameter,
// P0002 not found) so callers can tell them apart.
describe('srca_crm_merge', () => {
  test('everything ends up on the kept contact: people, inquiries, notes, emails (chosen main), phones once', async () => {
    const a = await crm.receiveInquiry(inquiry({ organization: 'Example Family Foundation', phone: '+677 555 1000' }));
    const b = await crm.receiveInquiry(inquiry({ organization: 'EXAMPLE FAMILY FOUNDATION', phone: '677-555-1000', name: 'Trustee' }));
    await db('crm_contact_phones').insert({ record_id: b.recordId, phone: '+677 999 2222', is_primary: false });
    await crm.addNote(b.recordId, { body: 'A note on the other one.' }, { user: { id: admin.id } });
    await db('crm_records').where({ id: a.recordId }).update({ notes: 'Kept notes.' });
    await db('crm_records').where({ id: b.recordId }).update({ notes: 'Other notes.', status: 'contacted' });
    await db('email_log').insert({ to_email: 'someone@example.org', template_key: 'crm_reply', subject: 's', status: 'logged', related_type: 'crm_record', related_id: String(b.recordId) });
    const [trusteeEmail] = await emailsOf(b.recordId);

    const out = await merge(a.recordId, b.recordId, trusteeEmail.id);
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

    // A later form from the merged contact's address lands on the kept one.
    const again = await crm.receiveInquiry(inquiry({ email: trusteeEmail.email }));
    assert.equal(again.recordId, a.recordId);
  });

  test('the example flag stays only when both were examples', async () => {
    const a = await crm.receiveInquiry(inquiry({ isExample: true }));
    const b = await crm.receiveInquiry(inquiry());
    await merge(a.recordId, b.recordId);
    assert.equal((await db('crm_records').where({ id: a.recordId }).first()).is_example, false);
  });

  test('refused: the same contact twice, an unknown contact (P0002), a main email from a third contact; nothing moves', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    const c = await crm.receiveInquiry(inquiry());
    await assert.rejects(merge(a.recordId, a.recordId), (err) => err.code === '22023');
    await assert.rejects(merge(a.recordId, 999999999), (err) => err.code === 'P0002');
    const [third] = await emailsOf(c.recordId);
    await assert.rejects(merge(a.recordId, b.recordId, third.id), (err) => err.code === '22023' && /main email/.test(err.message));
    assert.ok(await db('crm_records').where({ id: b.recordId }).first(), 'nothing merged');
  });

  test('a later change to a merged-away contact answers 404', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    await merge(a.recordId, b.recordId);
    await assert.rejects(crm.addNote(b.recordId, { body: 'Too late.' }, { user: { id: admin.id } }), (err) => err.status === 404);
  });

  // If a new table points at crm_records and the function does not move it, a merge
  // would fail on the foreign key or lose those rows; this list must change together
  // with the function.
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

// The old merge address must not come back by accident: it falls through to the
// contact route and answers 404 (403 for a viewer, who is refused before routing).
describe('the screens no longer merge (R7)', () => {
  test('the merge address is gone; viewers and admins alike get no merge screen', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    // GET /admin/inquiries/contacts/merge falls to the contact route (not an id) → 404.
    await request.get(`/admin/inquiries/contacts/merge?ids=${a.recordId}&ids=${b.recordId}`).set('Cookie', admin.cookie).expect(404);
    await form(admin, '/admin/inquiries/contacts/merge', { ids: [String(a.recordId), String(b.recordId)], keep: String(a.recordId) }).expect(404);
    await form(viewer, '/admin/inquiries/contacts/merge', { ids: [String(a.recordId), String(b.recordId)], keep: String(a.recordId) }).expect(403);
    assert.ok(await db('crm_records').where({ id: b.recordId }).first(), 'nothing merged');
  });
});
