// Overnight sweep, area "data": regression tests for the bugs fixed in Data → Tables
// (services/data.js, admin/tables.js) and the Data downloads (services/exports.js).
//   1. consent names never reach the append-only activity history (§15 minimal data)
//   2. the "All time" field entries and inquiries files keep every row
//   3. a key that has the right shape but can't exist is "not found", never a 400
//   4. the Projects file averages a summed percentage, as the screens do
//   5. deleting a field app help message removes its picture with it
//   6. two saves of the same row at once: the later one is refused (409), not lost
// (The focus move after a refused save is in tests/e2e/sweep-data.desktop.spec.js.)

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';

// A bigger pool than the usual 3: test 6 holds a row lock on one connection while two
// saves each wait inside their own transaction.
const { db } = await createTestApp({ env: { DB_POOL_MAX: '8' } });
const data = await import('../../src/services/data.js');
const exportsSvc = await import('../../src/services/exports.js');
const { rangeWindow } = await import('../../src/services/insights.js');
const { crmClock } = await import('../../src/services/crm.js');
const { indicatorReadings } = await import('../../src/services/indicator-readings.js');
const { getSessionUser } = await import('../../src/services/users.js');
const { HttpError } = await import('../../src/middleware/errors.js');

let req;
let admin;
const fx = {};

before(async () => {
  admin = await createUser({ roles: ['admin'] });
  req = { ip: '203.0.113.41', id: `sweep-data-${randomUUID()}`, get: () => undefined, headers: {}, session: null, user: await getSessionUser(admin.id) };
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const province = await db('provinces').orderBy('id').first('id');
  const project = async (slug) =>
    (
      await db('projects')
        .insert({ slug, name: `Sweep ${slug}`, project_type_id: type.id, focus_area_id: type.default_focus_area_id, province_id: province.id, area_label: 'Area', status: 'active', start_date: '2025-01-01', is_published: true })
        .returning('id')
    )[0].id;
  fx.projectA = await project(`sweep-a-${Date.now()}`);
  fx.projectB = await project(`sweep-b-${Date.now()}`);
  fx.field = await createUser({ roles: ['field'] });
});

/** A field entry, approved unless said otherwise. */
const entry = (projectId, extra = {}) => ({
  project_id: projectId,
  entry_type: 'people_served',
  submitted_by: fx.field.id,
  device_created_at: new Date(),
  visit_date: '2026-06-01',
  gps_status: 'skipped',
  status: 'approved',
  reviewed_by: admin.id,
  reviewed_at: new Date(),
  client_app_version: 'test',
  ...extra,
});

/** The rejection of `p`, or a failure when it resolves. */
async function rejection(p) {
  try {
    await p;
  } catch (err) {
    return err;
  }
  assert.fail('expected a refusal');
}

describe('1. consent names stay out of the activity history', () => {
  test('adding a consent record on Data → Tables keeps the names out of data.create', async () => {
    const { key } = await data.createRow(
      'consent_records',
      {
        consenter_name: 'Probe Parent',
        relationship: 'parent_or_guardian',
        subject_kind: 'child',
        subject_name: 'Probe Child',
        allows_photo: true,
        allows_story: false,
        allows_name: false,
        method: 'verbal_recorded_by_staff',
        obtained_at: '2026-11-30T10:00:00Z',
      },
      { req, from: 'json' },
    );
    fx.consent = key;
    const rows = await db('audit_log').where({ entity_id: key }).whereIn('entity_type', ['consent_records', 'consent_record']).select('action', 'before', 'after');
    const created = rows.find((r) => r.action === 'data.create');
    assert.ok(created, 'a data.create entry');
    assert.ok(rows.some((r) => r.action === 'consent.create'), 'and the consent service’s own entry');
    for (const r of rows) {
      const text = JSON.stringify([r.before, r.after]);
      assert.doesNotMatch(text, /Probe Parent|Probe Child/, `${r.action} keeps no name`);
    }
    assert.equal(created.after.consenter_name, undefined);
    assert.equal(created.after.subject_name, undefined);
    assert.equal(created.after.method, 'verbal_recorded_by_staff', 'the other values are kept');
  });

  test('renaming the person shown names the column, never the old or new name', async () => {
    await data.updateRow('consent_records', fx.consent, { subject_name: 'Probe Child Renamed' }, { req, from: 'json' });
    const row = await db('audit_log').where({ entity_type: 'consent_records', entity_id: fx.consent, action: 'data.update' }).orderBy('id', 'desc').first('before', 'after');
    assert.ok(row, 'a data.update entry');
    assert.ok(row.after.changed.includes('subject_name'), 'the change is named');
    assert.doesNotMatch(JSON.stringify([row.before, row.after]), /Probe Child/);
  });
});

describe('2. the All time downloads keep every row', () => {
  test('a field entry whose work was done before the first recorded arrival is in the All time file', async () => {
    // Work done long before the entry arrived (received today), and a baseline entry from
    // SRCA's program data, which the All time start leaves out on purpose.
    const [early] = await db('field_reports').insert(entry(fx.projectA, { visit_date: '2025-03-04' })).returning('id');
    const [baseline] = await db('field_reports').insert(entry(fx.projectA, { visit_date: '2025-02-01', client_app_version: 'srca-program-data' })).returning('id');
    const clock = await crmClock();
    const win = await rangeWindow('all', { clock });
    assert.ok(win.from > '2025-03-04', `the All time start (${win.from}) is after both entries, as in production`);
    const [{ n }] = await db('field_reports as fr')
      .join('projects as p', 'p.id', 'fr.project_id')
      .where('fr.status', 'approved')
      .whereNot('fr.entry_type', 'story')
      .where('p.is_draft', false)
      .whereNull('p.deleted_at')
      .count({ n: '*' });
    assert.equal(await exportsSvc.countExport(db, 'entries', { win, clock }), Number(n), 'every approved entry of a live project is counted');
    const ids = await db.transaction(async (trx) => {
      const { rows } = await exportsSvc.exportFile(trx, 'entries', { win, clock });
      const out = [];
      for await (const r of rows) out.push(r.id);
      return out;
    });
    assert.ok(ids.includes(early.id), 'the early entry is in the file');
    assert.ok(ids.includes(baseline.id), 'the baseline entry is in the file');
  });

  test('an example inquiry older than every real one is in the All time inquiries file while examples are hidden', async () => {
    const type = await db('inquiry_types').orderBy('id').first('id');
    const [record] = await db('crm_records').insert({ display_name: 'Sweep Funder', record_kind: 'individual', relationship_type: 'donor', country_code: 'US' }).returning('id');
    const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Sweep Funder', email: `sweep-${Date.now()}@example.org`, is_primary: true }).returning('id');
    const base = { record_id: record.id, contact_id: contact.id, inquiry_type_id: type.id, country_code: 'US', consent_to_contact: true, source_page: '/contact' };
    await db('inquiries').insert({ ...base, message: 'A real one, today' });
    const [old] = await db('inquiries').insert({ ...base, message: 'An example from last year', is_example: true, submitted_at: new Date('2025-05-05T00:00:00Z') }).returning('id');
    const had = await db('settings').where({ key: 'show_example_data' }).first('value');
    await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(false) });
    try {
      const clock = await crmClock();
      const win = await rangeWindow('all', { clock });
      assert.ok(win.from > '2025-05-05', `the All time start (${win.from}) ignores hidden examples`);
      const [{ n }] = await db('inquiries').where('is_spam', false).count({ n: '*' });
      assert.equal(await exportsSvc.countExport(db, 'inquiries', { win, clock }), Number(n));
      const ids = await db.transaction(async (trx) => {
        const { rows } = await exportsSvc.exportFile(trx, 'inquiries', { win, clock });
        const out = [];
        for await (const r of rows) out.push(r.id);
        return out;
      });
      assert.ok(ids.map(String).includes(String(old.id)), 'the old example inquiry is in the file');
    } finally {
      await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(had?.value ?? true) });
    }
  });

  test('a shorter period still starts on its first day', async () => {
    const clock = await crmClock();
    const win = await rangeWindow('30d', { clock });
    const [{ n }] = await db('field_reports as fr').where('fr.status', 'approved').whereNot('fr.entry_type', 'story').where('fr.visit_date', '>=', win.from).where('fr.visit_date', '<=', win.to).count({ n: '*' });
    assert.equal(await exportsSvc.countExport(db, 'entries', { win, clock }), Number(n));
  });
});

describe('3. a key that can’t exist is not found', () => {
  const notFound = (err, what) => {
    assert.ok(err instanceof HttpError, `${what}: an HttpError, not ${err?.code ?? err}`);
    assert.equal(err.status, 404, what);
  };

  test('searching a smallint table for a big number finds nothing (no database error)', async () => {
    const list = await data.listRows('provinces', { q: '40000' });
    assert.equal(list.total, 0);
    assert.equal((await data.listRows('provinces', { q: '0000000000000040000' })).total, 0, 'more digits than a key has: just no match');
    const province = await db('provinces').orderBy('id').first('id', 'name');
    assert.ok((await data.listRows('provinces', { q: String(province.id) })).rows.some((r) => r.key === String(province.id)), 'a real number is still found');
    assert.equal((await data.pickOptions('provinces', '40000')).length, 0, 'the reference box search too');
  });

  test('searching the holidays for a day that doesn’t exist finds nothing', async () => {
    assert.equal((await data.listRows('holidays', { q: '2026-02-30' })).total, 0);
  });

  test('opening, changing or deleting an impossible key is a 404', async () => {
    notFound(await rejection(data.getRow('provinces', '40000')), 'getRow provinces 40000');
    notFound(await rejection(data.getRow('holidays', '2026-02-30,SB')), 'getRow holidays 2026-02-30');
    notFound(await rejection(data.updateRow('provinces', '40000', { name: 'x' }, { req })), 'updateRow provinces 40000');
    notFound(await rejection(data.deletePreview('provinces', '40000')), 'deletePreview provinces 40000');
    notFound(await rejection(data.deleteRow('provinces', '40000', { req })), 'deleteRow provinces 40000');
  });

  test('a filter on a number no row can have is a 404, like any other filter that fits nothing', async () => {
    notFound(await rejection(data.listRows('focus_areas', { pillar_id: '99999' })), 'focus_areas ?pillar_id=99999');
    notFound(await rejection(data.listRows('holidays', { date: '2026-02-30' })), 'holidays ?date=2026-02-30');
    const pillar = await db('pillars').orderBy('id').first('id');
    assert.ok((await data.listRows('focus_areas', { pillar_id: String(pillar.id) })).total >= 0, 'a real filter still works');
  });
});

describe('4. the Projects file averages a summed percentage', () => {
  test('two entries of 80% and 90% read 85, as Data → Indicators does', async () => {
    const [metric] = await db('metric_definitions').insert({ key: `sweep_pct_${Date.now()}`, unit: 'percent', value_type: 'decimal', aggregation: 'sum', period: 'all_time', is_public: false }).returning('id');
    const [v] = await db('metric_definition_versions').insert({ metric_definition_id: metric.id, version_no: 1, label: 'Sweep share', definition_text: 'A share.', dedupe_rule_text: 'Once.' }).returning('id');
    await db('metric_definitions').where({ id: metric.id }).update({ published_version_id: v.id, draft_version_id: v.id });
    for (const value of [80, 90]) {
      const [r] = await db('field_reports').insert(entry(fx.projectB, { visit_date: '2026-07-01' })).returning('id');
      await db('field_metric_values').insert({ report_id: r.id, metric_definition_id: metric.id, value });
    }
    const clock = await crmClock();
    const got = await db.transaction(async (trx) => {
      const { rows } = await exportsSvc.exportFile(trx, 'projects', { win: null, clock });
      for await (const r of rows) if (Number(r.id) === Number(fx.projectB)) return r.metric_totals?.[String(metric.id)];
      return undefined;
    });
    assert.equal(Number(got), 85, `the file reads ${got}`);
    const win = await rangeWindow('all', { clock });
    const reading = (await indicatorReadings(win)).rows.find((r) => r.id === Number(metric.id)).projects.find((p) => p.id === Number(fx.projectB)).reading;
    assert.equal(Number(got), reading, 'the same as Data → Indicators');
  });
});

describe('5. deleting a field app help message removes its picture', () => {
  test('the picture is soft-deleted in the same step, and the delete page says so', async () => {
    const [m] = await db('media')
      .insert({ kind: 'help_picture', mime_type: 'image/jpeg', width: 640, height: 480, byte_size: 4, sha256: 'c'.repeat(64), keep_internal: true, review_status: 'rejected', report_id: null, uploaded_by: fx.field.id })
      .returning('id');
    const id = randomUUID();
    await db('field_help_messages').insert({ id, user_id: fx.field.id, message: 'Help, with a photo', media_id: m.id, device_created_at: new Date(), client_app_version: 'test' });
    const preview = await data.deletePreview('field_help_messages', id);
    assert.match(preview.how, /picture/i, 'the delete page mentions the picture');
    assert.deepEqual(preview.blockers, []);
    const out = await data.deleteRow('field_help_messages', id, { req });
    assert.equal(out.soft, false);
    assert.match(out.message, /picture/i);
    assert.equal(await db('field_help_messages').where({ id }).first('id'), undefined, 'the message is gone');
    const media = await db('media').where({ id: m.id }).first('deleted_at');
    assert.ok(media.deleted_at, 'the picture is deleted with it');
    assert.ok(await db('audit_log').where({ action: 'media.delete', entity_type: 'media', entity_id: String(m.id) }).first('id'), 'and its removal is audited');
  });

  test('a message without a picture is deleted as before', async () => {
    const id = randomUUID();
    await db('field_help_messages').insert({ id, user_id: fx.field.id, message: 'Help, no photo', device_created_at: new Date(), client_app_version: 'test' });
    const out = await data.deleteRow('field_help_messages', id, { req });
    assert.equal(out.soft, false);
    assert.equal(await db('field_help_messages').where({ id }).first('id'), undefined);
  });
});

describe('6. two saves of the same row at once', () => {
  test('the later one is refused with 409 instead of silently overwriting the first', async () => {
    const [p] = await db('provinces').insert({ name: `Sweep Race ${Date.now()}` }).returning(['id', 'updated_at']);
    const expectedUpdatedAt = new Date(p.updated_at).toISOString();
    let saves;
    // A third transaction holds the row, so both saves pass the early check and then
    // wait at their UPDATE; releasing it lets them run one after the other.
    await db.transaction(async (lock) => {
      await lock('provinces').where({ id: p.id }).forUpdate().first('id');
      saves = ['A', 'B'].map((x) => data.updateRow('provinces', String(p.id), { name: `Sweep Race ${x} ${p.id}` }, { req, expectedUpdatedAt }));
      saves.forEach((s) => s.catch(() => {}));
      for (let i = 0; i < 200; i += 1) {
        // Asked outside the lock's transaction: inside one, pg_stat_activity is a snapshot
        // taken once and never refreshed.
        const { rows } = await db.raw("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
        if (rows[0].n >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
    });
    const results = await Promise.allSettled(saves);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    assert.equal(ok.length, 1, `one save wins (${results.map((r) => r.status).join(', ')})`);
    assert.equal(refused.length, 1);
    assert.equal(refused[0].reason.status, 409);
    assert.equal(refused[0].reason.code, 'stale_update');
    const row = await db('provinces').where({ id: p.id }).first('name');
    assert.equal(row.name, ok[0].value.row.name, 'the saved name is the winner’s');
    const updates = await db('audit_log').where({ entity_type: 'provinces', entity_id: String(p.id), action: 'data.update' }).count({ n: '*' });
    assert.equal(Number(updates[0].n), 1, 'one change in the history');
  });

  test('a save with no expected time (an API caller) still works', async () => {
    const [p] = await db('provinces').insert({ name: `Sweep Plain ${Date.now()}` }).returning('id');
    const out = await data.updateRow('provinces', String(p.id), { name: `Sweep Plain changed ${p.id}` }, { req });
    assert.equal(out.changed, true);
  });
});
