// Regression test for the final sweep's integration (2026-12-03): two fix lanes met in
// the quarterly report. fx/time made the report's story window follow the
// staff_time_zone setting (public-safe.js storyWindow), and fx/sec added a Send check
// for stories that left the website (quarterly-reports.js notOnWebsite), which built
// its own window on STAFF_TZ alone. With the setting on another zone, a withdrawn story
// the draft named near the end of the quarter fell outside the check's window and Send
// went ahead. The check now uses storyWindow, so it looks at the stories the draft was
// written from.
//
// Set-up: this file's own database (createTestApp), STAFF_TZ on Honiara as on
// production, the staff_time_zone setting moved to Denver for the test.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { db } = await createTestApp({ env: { STAFF_TZ: 'Pacific/Guadalcanal' } });
const { default: config } = await import('../../src/config.js');
const { setSetting } = await import('../../src/services/settings.js');

describe('quarterly report Send: the withdrawn-story check uses the report’s own story window', () => {
  after(() => setSetting('staff_time_zone', config.staffTz));

  test('with the setting on Denver, a story from the quarter’s last evening that was withdrawn blocks Send', async () => {
    assert.equal(config.staffTz, 'Pacific/Guadalcanal');
    const qr = await import('../../src/services/quarterly-reports.js');
    await setSetting('staff_time_zone', 'America/Denver');

    const [admin, field] = await Promise.all([signedInCookie(['admin']), signedInCookie(['field'])]);
    const adminUser = { id: admin.id, roles: ['admin'] };
    const req = { ip: '203.0.113.92', id: `final-int-${randomBytes(3).toString('hex')}`, get: () => undefined, headers: {}, session: null, user: adminUser };

    // Last quarter on the Denver clock: a real published project with an approved visit.
    const period = (await qr.quarterOptions())[1];
    const type = await db('project_types').first('id', 'default_focus_area_id');
    const [project] = await db('projects')
      .insert({
        slug: `final-int-${process.pid}`,
        name: `Final integration garden ${process.pid}`,
        project_type_id: type.id,
        focus_area_id: type.default_focus_area_id,
        province_id: (await db('provinces').first('id')).id,
        area_label: 'Auki area, Malaita',
        status: 'active',
        start_date: period.start,
        is_published: true,
        is_draft: false,
      })
      .returning('*');
    await db('field_reports').insert({ id: randomUUID(), project_id: project.id, entry_type: 'visit', submitted_by: field.id, device_created_at: new Date(), visit_date: `${period.start.slice(0, 8)}15`, gps_status: 'skipped', status: 'approved', reviewed_by: admin.id, reviewed_at: new Date(), client_app_version: 'test' });

    // 22:00 UTC on the quarter's last day: that afternoon in Denver (in the quarter), but
    // already the next morning in Honiara (outside it on STAFF_TZ's clock).
    const [consent] = await db('consent_records')
      .insert({ consenter_name: 'Story teller', relationship: 'self', subject_kind: 'adult', allows_story: true, method: 'signed_paper', obtained_by: field.id, obtained_at: new Date(`${period.start}T00:00:00Z`) })
      .returning('id');
    const [story] = await db('stories').insert({ project_id: project.id, consent_record_id: consent.id, status: 'published', published_at: new Date(`${period.end}T22:00:00Z`), published_by: admin.id }).returning('id');
    const storyTitle = `The last evening of the quarter ${process.pid}`;
    const [version] = await db('story_versions').insert({ story_id: story.id, version_no: 1, title: storyTitle, body: 'We harvested.', created_by: admin.id }).returning('id');
    await db('stories').where({ id: story.id }).update({ published_version_id: version.id });

    const id = await qr.createReport({ quarter: period.key }, { req });
    assert.ok(qr.reportText(await qr.getReport(id)).includes(`“${storyTitle}”`), 'the draft names the story (Denver’s window)');
    await db('quarterly_reports').where({ id }).update({ test_sent_at: db.fn.now(), test_sent_to_user: admin.id, edited_after_test: false });
    const notPublic = async () => (await qr.sendBlockers(await qr.getReport(id), { numbers: { remaining: 1, done: 0 } })).filter((b) => b.code === 'not_public');
    assert.deepEqual(await notPublic(), [], 'nothing is blocked while the story is on the website');

    // The story's consent is withdrawn after the test was sent.
    await db('consent_records').where({ id: consent.id }).update({ withdrawn_at: db.fn.now(), withdrawn_by: admin.id, withdrawal_reason: 'Asked in person' });
    assert.deepEqual(
      (await notPublic()).map((b) => b.text),
      [`“${storyTitle}” is no longer on the website. Take it out of the report, then send a new test to yourself.`],
    );
  });
});
