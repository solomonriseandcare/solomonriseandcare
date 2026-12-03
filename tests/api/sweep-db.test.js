// Overnight sweep, area "db": regression tests for its confirmed findings.
//
// inquiry_types.default_owner_id is retired. Since the 2026-12 redesign a new inquiry is
// announced to the team inbox and to staff who switched inquiry emails on
// (services/notify.js); nothing reads an inquiry type's owner (DECISIONS: "Owners are
// retired from routing and the screens"; tests/api/forms.test.js checks the owner is not
// emailed). Data → Tables used to offer it as "Who is told about new ones", so an admin
// could set it and believe inquiry routing was set up. It is now shown read-only, marked
// as no longer used, and the JSON API refuses a save naming it (422), like
// crm_records.owner_id (src/admin/tables/crm.js).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { TABLES_BY_NAME } = await import('../../src/admin/tables.js');

let admin;
let typeId;
const get = (url) => request.get(url).set('Cookie', admin.cookie);
const api = (method, url) => request[method](url).set('Cookie', admin.cookie).set('X-CSRF-Token', admin.csrf);
const ownerOf = async (id) => (await db('inquiry_types').where({ id }).first('default_owner_id')).default_owner_id;

before(async () => {
  const { id, cookie } = await signedInCookie(['admin']);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  admin = { id, cookie, csrf: res.body.csrfToken };
  typeId = (await db('inquiry_types').where({ key: 'university' }).first('id')).id;
  await db('inquiry_types').where({ id: typeId }).update({ default_owner_id: null });
});

describe('inquiry types: the retired default owner (sweep db, finding 1)', () => {
  test('the table definition shows it read-only and says it is no longer used', () => {
    const t = TABLES_BY_NAME.get('inquiry_types');
    const owner = t.columns.find((c) => c.name === 'default_owner_id');
    assert.ok(owner, 'the column is still listed (the data stays visible)');
    assert.equal(owner.readOnly, true);
    assert.match(owner.label, /no longer used/i);
    assert.match(owner.help, /No longer used/);
    assert.match(owner.help, /team inbox/);
    // No wording on the table still claims the owner decides who is told.
    const words = [t.about, ...t.columns.map((c) => `${c.label} ${c.help ?? ''}`)].join(' ');
    assert.doesNotMatch(words, /Who is told about new ones|who is told about each|tell every admin/i);
  });

  test('a JSON save naming it is refused with 422, and nothing is saved', async () => {
    const res = await api('patch', `/api/admin/data/inquiry_types/${typeId}`).send({ default_owner_id: admin.id });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.match(res.body.error.message, /can’t be changed here/);
    assert.equal(await ownerOf(typeId), null);

    const made = await api('post', '/api/admin/data/inquiry_types').send({ key: 'sweep_db_kind', label: 'Sweep kind', default_owner_id: admin.id });
    assert.equal(made.status, 422, JSON.stringify(made.body));
    assert.match(made.body.error.message, /can’t be set here/);
    assert.equal(await db('inquiry_types').where({ key: 'sweep_db_kind' }).first('id'), undefined);

    // The rest of the row still saves as before.
    await api('patch', `/api/admin/data/inquiry_types/${typeId}`).send({ label: 'University (renamed)' }).expect(200);
    assert.equal((await db('inquiry_types').where({ id: typeId }).first('label')).label, 'University (renamed)');
  });

  test('the edit form has no box for it, and a posted value is ignored', async () => {
    const edit = await get(`/admin/data/inquiry_types/${typeId}/edit`).expect(200);
    assert.ok(!/name="default_owner_id"/.test(edit.text), 'the edit form offers no box for the retired owner');
    assert.ok(!/Who is told about new ones/.test(edit.text), 'the edit form no longer says the owner is told');
    await request
      .post(`/admin/data/inquiry_types/${typeId}`)
      .set('Cookie', admin.cookie)
      .type('form')
      .send({ _csrf: admin.csrf, label: 'University', sort_order: '4', default_owner_id: String(admin.id) })
      .expect(303);
    assert.equal(await ownerOf(typeId), null);
  });
});
