// Data → Tables and the final polish's new tables (FINAL_POLISH_PROMPT.md D10): the
// generic table routes can never be used to read someone's unsent reply or to undo a
// person's choice. field_help_reply_drafts is hidden; project_followers,
// email_suppressions, quarterly_reports, ai_requests and share_click_counts are read-only,
// each refusal saying where to go instead; the address fingerprint is never sent. Also
// the descriptor rules of src/admin/tables.js for the new columns, and the retired
// require_publish_approval row marked hidden (services/data.js applies it: data lane).
// (tests/api/data-screen.test.js walks every table once its CASES list has these six:
// NOTES/lanes/foundation-db-requests.md item 1.)

// (That request is done: data-screen.test.js's CASES now lists all six tables, so they
// are also walked there.)
//
// Why these tables are closed: an unsent reply is private to the person writing it; a
// follow, a suppression (someone asked to stop emails) and a report record a person's
// choice or a history the Data screen must not quietly rewrite; the AI request log and
// share counts are records only. Each refusal is a 405 with a sentence saying where the
// thing is changed instead.
//
// Set-up: one database (plain seed) and an admin session from signedInCookie(). The
// before() hook writes one row in each new table, including a private draft reply whose
// words the test then looks for in the rendered page.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { TABLES_BY_NAME } = await import('../../src/admin/tables.js');

let admin;
const fx = {};
const get = (url) => request.get(url).set('Cookie', admin.cookie);
const api = (method, url) => request[method](url).set('Cookie', admin.cookie).set('X-CSRF-Token', admin.csrf);
// A documented refusal: 405 not_offered with a reason long enough to help someone.
const refused = (res, what) => {
  assert.equal(res.status, 405, `${what}: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.error.code, 'not_offered', what);
  assert.ok(res.body.error.message.length > 20, `${what}: the refusal says why`);
};

before(async () => {
  const { id, cookie } = await signedInCookie(['admin']);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  admin = { id, cookie, csrf: res.body.csrfToken };
  const [type] = await db('project_types').orderBy('id').limit(1).select('id', 'default_focus_area_id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const [project] = await db('projects')
    .insert({ slug: `dt-${Date.now()}`, name: 'Data tables project', project_type_id: type.id, focus_area_id: type.default_focus_area_id, province_id: province.id, area_label: 'Area', start_date: '2026-01-01' })
    .returning('id');
  const [record] = await db('crm_records').insert({ display_name: 'Follower', record_kind: 'individual', relationship_type: 'donor', country_code: 'US' }).returning('id');
  const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Follower', email: `follower-${Date.now()}@example.org`, is_primary: true }).returning('id');
  fx.follower = (await db('project_followers').insert({ project_id: project.id, contact_id: contact.id }).returning('id'))[0].id;
  fx.suppression = (await db('email_suppressions').insert({ email_hash: 'b'.repeat(64), category: 'project_updates', project_id: project.id, source: 'one_click' }).returning('id'))[0].id;
  fx.report = (await db('quarterly_reports').insert({ period_start: '2026-10-01', period_end: '2026-12-31', title: 'Q4 2026 (October to December)' }).returning('id'))[0].id;
  fx.ai = (await db('ai_requests').insert({ purpose: 'quarterly_report', report_id: fx.report, status: 'ok', input_tokens: 10, output_tokens: 20 }).returning('id'))[0].id;
  await db('share_click_counts').insert({ day: '2026-11-30', platform: 'whatsapp', clicks: 3 });
  const [message] = await db('field_help_messages')
    .insert({ id: '0b6f4a52-1111-4c3e-9d5e-000000000001', user_id: admin.id, message: 'Help', device_created_at: new Date(), client_app_version: 'test' })
    .returning('id');
  await db('field_help_reply_drafts').insert({ message_id: message.id, author_id: admin.id, body: 'A private unsent reply' });
});

// One test per table (the read-only ones are generated from the list below), then the
// descriptor checks: new columns are described, private text is never copied into the
// audit log by value, and the email fingerprint (email_hash) is a secret column.
describe('the new tables in Data → Tables (D10)', () => {
  test('unsent field app help replies are hidden: not listed, not opened, not changed', async () => {
    const t = TABLES_BY_NAME.get('field_help_reply_drafts');
    assert.equal(t.hidden, true);
    for (const a of ['list', 'view', 'create', 'update', 'delete']) assert.notEqual(t.actions[a], true, a);
    const base = '/api/admin/data/field_help_reply_drafts';
    refused(await get(base), 'list');
    refused(await get(`${base}/x`), 'view');
    refused(await api('post', base).send({ body: 'x' }), 'create');
    refused(await api('patch', `${base}/x`).send({}), 'update');
    refused(await api('delete', `${base}/x`).send({}), 'delete');
    const page = await get('/admin/data/field_help_reply_drafts').expect(200);
    assert.doesNotMatch(page.text, /A private unsent reply/);
  });

  const readOnly = [
    ['project_followers', () => fx.follower, { stop_reason: 'changed here' }],
    ['email_suppressions', () => fx.suppression, { category: 'news' }],
    ['quarterly_reports', () => fx.report, { title: 'Changed' }],
    ['ai_requests', () => fx.ai, { status: 'failed' }],
  ];
  for (const [table, key, change] of readOnly) {
    test(`${table}: listed and opened, never added, changed or deleted here`, async () => {
      const base = `/api/admin/data/${table}`;
      const list = await get(base).expect(200);
      assert.ok(list.body.rows.length >= 1);
      const row = await get(`${base}/${key()}`).expect(200);
      refused(await api('post', base).send(change), `${table} create`);
      refused(await api('patch', `${base}/${key()}`).send(change), `${table} update`);
      refused(await api('delete', `${base}/${key()}`).send({}), `${table} delete`);
      await get(`/admin/data/${table}`).expect(200);
      if (table === 'email_suppressions') {
        assert.ok(!Object.hasOwn(row.body.values, 'email_hash'), 'the address fingerprint is never sent');
        assert.doesNotMatch(JSON.stringify(list.body), /bbbbbbbb/);
      }
      assert.ok(await db(table).where({ id: key() }).first(), 'still there');
    });
  }

  test('share_click_counts: listed only', async () => {
    const list = await get('/api/admin/data/share_click_counts').expect(200);
    assert.match(JSON.stringify(list.body.rows), /whatsapp/);
    refused(await api('post', '/api/admin/data/share_click_counts').send({ day: '2026-12-01', platform: 'x', clicks: 1 }), 'create');
  });

  test('every new column is described, the private ones never audited by value', () => {
    const cols = {
      projects: ['is_draft', 'deleted_at', 'deleted_by', 'deleted_was_published', 'deleted_pin_id'],
      inquiries: ['archived_at', 'archived_by', 'project_updates_opt_in'],
      crm_records: ['archived_at', 'archived_by'],
      crm_contacts: ['newsletter_opt_in_source', 'newsletter_opt_in_by'],
      crm_notes: ['board_only'],
      field_help_messages: ['read_at', 'read_by', 'pinned_at', 'pinned_by'],
      public_documents: ['description', 'document_date', 'period_year', 'sort_order'],
    };
    for (const [table, names] of Object.entries(cols)) {
      for (const n of names) assert.ok(TABLES_BY_NAME.get(table).columnsByName.get(n), `${table}.${n}`);
    }
    assert.equal(TABLES_BY_NAME.get('field_help_reply_drafts').columnsByName.get('body').auditValue, false);
    assert.equal(TABLES_BY_NAME.get('email_suppressions').columnsByName.get('email_hash').type, 'secret');
    assert.equal(TABLES_BY_NAME.get('public_documents').columnsByName.get('sort_order').readOnly, true);
  });

  test('the retired require_publish_approval row is marked hidden, with the reason', () => {
    const { hiddenRows } = TABLES_BY_NAME.get('settings');
    assert.deepEqual([hiddenRows.column, [...hiddenRows.values]], ['key', ['require_publish_approval']]);
    assert.match(hiddenRows.reason, /no longer used/);
  });
});
