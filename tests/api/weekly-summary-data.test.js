// The Monday summary after the final polish (R34): only people who see the Dashboard
// (dashboard.view, D4) get it, so a Website editor gets none even with it switched on
// and things waiting; an archived message is not "waiting" or "late" (D2); overdue
// check-ins of a project in Recently deleted or a draft are left out (D8).
//
// Set-up: createTestApp with the demo seed and example data off. Three staff accounts
// (admin, editor, viewer) are created; the editor and viewer switch the summary on
// themselves. before() then adds a 30-day-old unanswered inquiry, an archived one, and
// three projects each with a check-in 30 days overdue: one live, one in Recently
// deleted and one draft. The tests call notify.buildWeeklySummary() directly and read
// what each recipient would be sent; no email is sent.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const notify = await import('../../src/services/notify.js');
const settings = await import('../../src/services/settings.js');

const tag = randomUUID().slice(0, 8);
let admin;
let editor;
let viewer;
const ids = {};

// A project with one check-in due 30 days ago and not done, so it is overdue.
async function project(name, extra = {}) {
  const base = await db('projects').first('project_type_id', 'focus_area_id', 'province_id');
  const [p] = await db('projects')
    .insert({ ...base, slug: `ws-${randomUUID().slice(0, 8)}`, name, area_label: 'Honiara', status: 'active', start_date: '2026-01-01', is_published: false, ...extra })
    .returning('id');
  const [rule] = await db('project_checkin_rules')
    .insert({ project_id: p.id, name: 'Monthly visit', entry_type: 'visit', schedule: 'once', first_due_offset_days: 0, photos_required: 0, report_required: true, counts_toward_completion: false, weight: 1, sort_order: 0, start_date: '2026-01-01', due_window_days: 3 })
    .returning('id');
  await db('checkins').insert({ rule_id: rule.id, due_date: db.raw('srca_today() - 30') });
  return p.id;
}

before(async () => {
  await settings.setSetting('show_example_data', false, null);
  settings.clearSettingsCache();
  admin = await createUser({ roles: ['admin'], displayName: 'Summary Admin', email: `ws-admin-${tag}@solomonriseandcare.org` });
  editor = await createUser({ roles: ['editor'], displayName: 'Summary Editor', email: `ws-editor-${tag}@solomonriseandcare.org` });
  viewer = await createUser({ roles: ['viewer'], displayName: 'Summary Viewer', email: `ws-viewer-${tag}@solomonriseandcare.org` });
  // Both switched it on themselves: only the viewer may have it.
  for (const u of [editor, viewer]) await db('user_preferences').insert({ user_id: u.id, notify_weekly_summary: true }).onConflict('user_id').merge();

  const base = await db('inquiries').first('record_id', 'contact_id', 'inquiry_type_id', 'country_code');
  const late = async (extra = {}) =>
    (await db('inquiries').insert({ ...base, is_example: false, message: 'Late one', consent_to_contact: true, source_page: '/contact', submitted_at: db.raw("now() - interval '30 days'"), ...extra }).returning('id'))[0].id;
  ids.late = await late();
  ids.archived = await late({ archived_at: db.fn.now() });
  ids.live = await project(`Live overdue ${tag}`);
  ids.deleted = await project(`Deleted overdue ${tag}`, { deleted_at: db.fn.now() });
  ids.draft = await project(`Draft overdue ${tag}`, { is_draft: true });
});

test('a Website editor gets no weekly summary, even switched on; View only and admins do', async () => {
  const summary = await notify.buildWeeklySummary();
  const to = summary.recipients.map((r) => r.to);
  assert.ok(to.includes(admin.email));
  assert.ok(to.includes(viewer.email));
  assert.ok(!to.includes(editor.email), 'no Website editor');
  assert.equal(notify.WEEKLY_SUMMARY_CAPABILITY, 'dashboard.view');
});

test('an archived message is neither late nor listed; deleted and draft projects’ check-ins are left out', async () => {
  const summary = await notify.buildWeeklySummary();
  const mine = summary.recipients.find((r) => r.to === admin.email);
  const text = mine.data.summary;
  assert.ok(text.includes(`Inquiry #${ids.late} `), 'the late message is listed');
  assert.ok(!text.includes(`Inquiry #${ids.archived} `), 'the archived one is not');
  assert.ok(text.includes(`Live overdue ${tag}`));
  assert.ok(!text.includes(`Deleted overdue ${tag}`), 'a project in Recently deleted is left out');
  assert.ok(!text.includes(`Draft overdue ${tag}`), 'a draft is left out');
  const lateRows = await db('inquiries as i')
    .whereNull('i.first_staff_response_at')
    .where({ 'i.is_spam': false, 'i.is_example': false })
    .whereNull('i.archived_at')
    .where('i.submitted_at', '<', db.raw("now() - interval '20 days'"))
    .count({ n: '*' })
    .first();
  assert.ok(mine.counts.inquiriesLate >= Number(lateRows.n), 'every late, unarchived real message is counted');
});
