// Admin settings (§9.13): typed values with the §9.13 defaults as fallbacks, a short
// per-instance cache, validation, and a settings.update audit entry for every change
// (§15).
//
// How settings work: each setting is one row in the settings table (key, value as
// jsonb, updated_by). src/services/settings.js knows every key, its type (a Zod
// schema) and its code default; a missing or broken row reads as the default, so the
// app never fails on a bad setting. Reads are cached for a short time per server.
// Set-up: one database through createTestApp, the service called directly with one
// admin from createUser. The cache is cleared before each test so each read sees the
// table as the test left it.

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';

const { db } = await createTestApp();
const settings = await import('../../src/services/settings.js');
const { default: config, DEFAULT_STAFF_TZ } = await import('../../src/config.js');

const SIGNATURE =
  '{name}\nSolomon Rise & Care Association\nRising together, caring forever.\n+677 756 6868 · contact@solomonriseandcare.org\nsolomonriseandcare.org';

let admin;
before(async () => {
  admin = await createUser({ roles: ['admin'] });
});
beforeEach(() => settings.clearSettingsCache());

// The raw stored value, and the settings.update audit rows for one key.
const stored = async (key) => (await db('settings').where({ key }).first())?.value;
const auditsFor = (key) => db('audit_log').where({ action: 'settings.update', entity_id: key }).orderBy('id');

describe('defaults', () => {
  test('match §9.13', () => {
    assert.deepEqual({ ...settings.SETTING_DEFAULTS, business_days: [...settings.SETTING_DEFAULTS.business_days] }, {
      show_example_data: true,
      require_publish_approval: false,
      // STAFF_TZ, or Pacific/Guadalcanal when it is unset (a developer's .env may set it).
      staff_time_zone: process.env.STAFF_TZ?.trim() || 'Pacific/Guadalcanal',
      business_days: [1, 2, 3, 4, 5],
      inquiry_response_business_days: 5,
      auto_reply_enabled: true,
      require_mfa_for_field: false, // off by team decision (DECISIONS §44)
      field_photo_max_px: 1600,
      field_photo_quality: 0.7,
      field_wifi_only_default: false,
      field_upcoming_days: 14,
      online_giving_link: null,
      notification_email: null,
      email_signature: SIGNATURE,
      email_signature_logo: true,
      // Final polish (F8): code defaults, no rows needed (D10).
      key_figures: [
        { id: 'education', key: 'impact.figures.education', metric: 'people_served', pillar: 'education' },
        { id: 'water', key: 'impact.figures.water', metric: 'wash_stations_built', pillar: null },
        { id: 'jobs', key: 'impact.figures.jobs', metric: 'employees', pillar: null },
      ],
      show_example_projects: false,
      // Julian, 2026-12-03 (DECISIONS §153): on unless an admin turns it off, no row needed.
      label_example_projects: true,
      share_kit: {
        text: null,
        hashtags: [],
        link: '/',
        buttons: { facebook: true, whatsapp: true, instagram: true, tiktok: true, x: true, linkedin: true, copy: true },
        flyers: { square: null, tall: null, link: null },
      },
      news_sending_enabled: false,
      project_updates_enabled: false,
      ai_features_enabled: false,
    });
    assert.equal(DEFAULT_STAFF_TZ, 'Pacific/Guadalcanal');
    assert.equal(settings.SETTING_DEFAULTS.staff_time_zone, config.staffTz);
  });

  test('the seeded rows hold the defaults', async () => {
    const seeded = await settings.getSettings();
    // Except the staff time zone: db/seed.sql seeds the Solomon Islands (admin and field
    // app redesign, brief §2.11), while the default for a missing row comes from STAFF_TZ.
    assert.equal(seeded.staff_time_zone, 'Pacific/Guadalcanal');
    assert.deepEqual({ ...seeded, staff_time_zone: null }, { ...settings.SETTING_DEFAULTS, staff_time_zone: null });
  });

  test('a missing row, or one that no longer fits its type, reads as the default', async () => {
    await db('settings').where({ key: 'field_upcoming_days' }).del();
    await db('settings').where({ key: 'field_photo_quality' }).update({ value: db.raw(`'"very high"'::jsonb`) });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('field_upcoming_days'), 14);
    assert.equal(await settings.getSetting('field_photo_quality'), 0.7);
    // Put them back for the tests below.
    await settings.setSetting('field_photo_quality', 0.7, admin);
  });

  test('unknown keys throw', async () => {
    await assert.rejects(settings.getSetting('no_such_setting'), /Unknown setting/);
    await assert.rejects(settings.setSetting('no_such_setting', 1, admin), /Unknown setting/);
    await assert.rejects(settings.setSettings({ no_such_setting: 1 }, admin), { status: 400, code: 'unknown_setting' });
  });
});

describe('changing settings', () => {
  test('a change is stored as typed JSON, read back at once, and audited with before and after', async () => {
    await settings.setSetting('require_mfa_for_field', true, admin);
    assert.equal(await stored('require_mfa_for_field'), true);
    assert.equal(await settings.getSetting('require_mfa_for_field'), true);
    const row = await db('settings').where({ key: 'require_mfa_for_field' }).first();
    assert.equal(row.updated_by, admin.id);

    const [entry] = await auditsFor('require_mfa_for_field');
    assert.equal(entry.actor_user_id, admin.id);
    assert.equal(entry.entity_type, 'setting');
    assert.deepEqual(entry.before, { require_mfa_for_field: false });
    assert.deepEqual(entry.after, { require_mfa_for_field: true });
    await settings.setSetting('require_mfa_for_field', false, admin);
  });

  test('setting the same value again writes no audit entry', async () => {
    await settings.setSetting('auto_reply_enabled', true, admin);
    assert.equal((await auditsFor('auto_reply_enabled')).length, 0);
  });

  test('arrays and nulls survive the jsonb round trip', async () => {
    await settings.setSetting('business_days', [5, 1, 3, 3], admin);
    assert.deepEqual(await stored('business_days'), [1, 3, 5], 'sorted, without repeats');
    assert.deepEqual(await settings.getSetting('business_days'), [1, 3, 5]);
    await settings.setSetting('online_giving_link', 'https://give.example.org/srca', admin);
    assert.equal(await settings.getSetting('online_giving_link'), 'https://give.example.org/srca');
    await settings.setSetting('online_giving_link', '', admin);
    assert.equal(await stored('online_giving_link'), null, 'an emptied field is JSON null, not SQL NULL');
    assert.equal(await settings.getSetting('online_giving_link'), null);
  });

  // Every bad value is refused with a Zod error before anything is written; a form
  // that changes several settings is all or nothing.
  test('values are validated, and a bad value writes nothing', async () => {
    const bad = [
      ['online_giving_link', 'http://insecure.example.org'],
      ['online_giving_link', 'javascript:alert(1)'],
      ['notification_email', 'not an email'],
      ['staff_time_zone', 'Mars/Olympus_Mons'],
      ['business_days', []],
      ['business_days', [0, 8]],
      ['field_upcoming_days', 90],
      ['field_photo_quality', 2],
      ['show_example_data', 'false'],
      ['email_signature', 'x'.repeat(601)],
      ['email_signature', Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join('\n')],
      ['email_signature', null],
      ['email_signature_logo', 'yes'],
    ];
    for (const [key, value] of bad) {
      await assert.rejects(settings.setSetting(key, value, admin), { name: 'ZodError' }, `${key} = ${JSON.stringify(value)}`);
    }
    await assert.rejects(settings.setSettings({ inquiry_response_business_days: 7, field_upcoming_days: 0 }, admin), { name: 'ZodError' });
    assert.equal(await stored('inquiry_response_business_days'), 5, 'the valid half of a bad form is not saved either');
  });

  test('several settings change together, one audit entry each', async () => {
    // A zone neither the old seed (America/Denver) nor the new one (Pacific/Guadalcanal) holds.
    const changed = await settings.setSettings(
      { staff_time_zone: 'Pacific/Auckland', field_upcoming_days: 21, field_wifi_only_default: false },
      admin,
    );
    assert.deepEqual(changed.sort(), ['field_upcoming_days', 'staff_time_zone']);
    assert.equal(await settings.getSetting('staff_time_zone'), 'Pacific/Auckland');
    assert.equal((await auditsFor('staff_time_zone')).length, 1);
    assert.equal((await auditsFor('field_wifi_only_default')).length, 0);
    // The SQL views read the same row, so "today" follows the new zone at once.
    const { rows } = await db.raw("select srca_today() = (now() at time zone 'Pacific/Auckland')::date as same");
    assert.equal(rows[0].same, true);
  });

  test('the email signature: plain text, line endings normalised, at most 600 characters and 10 lines', async () => {
    await settings.setSetting('email_signature', '{name}  \r\nSRCA\r\n\r\nHoniara   \n', admin);
    assert.equal(await stored('email_signature'), '{name}\nSRCA\n\nHoniara');
    assert.equal(await settings.getSetting('email_signature'), '{name}\nSRCA\n\nHoniara');
    await settings.setSetting('email_signature', Array.from({ length: 10 }, () => 'x'.repeat(50)).join('\n'), admin);
    await settings.setSetting('email_signature', '', admin);
    assert.equal(await settings.getSetting('email_signature'), '', 'an empty signature adds nothing to emails');
    await settings.setSetting('email_signature_logo', false, admin);
    assert.equal(await settings.getSetting('email_signature_logo'), false);
    await settings.setSettings({ email_signature: SIGNATURE, email_signature_logo: true }, admin);
    assert.equal(await settings.getSetting('email_signature'), SIGNATURE);
  });

  // The cache trade-off: a change made through the service is seen at once on this
  // server; a change written by another server (here, straight to the table) is seen
  // when the short cache expires.
  test('reads are cached briefly; a change made through the service is seen at once', async () => {
    assert.equal(await settings.getSetting('notification_email'), null);
    await db('settings').where({ key: 'notification_email' }).update({ value: db.raw(`'"elsewhere@example.org"'::jsonb`) });
    assert.equal(await settings.getSetting('notification_email'), null, 'another instance’s change arrives within the cache time');
    await settings.setSetting('notification_email', 'staff@example.org', admin);
    assert.equal(await settings.getSetting('notification_email'), 'staff@example.org');
  });

  test('a change inside a caller’s transaction rolls back with it, audit entry included', async () => {
    await assert.rejects(
      db.transaction(async (trx) => {
        await settings.setSetting('inquiry_response_business_days', 8, admin, { trx });
        throw new Error('caller failed');
      }),
      /caller failed/,
    );
    assert.equal(await stored('inquiry_response_business_days'), 5);
    assert.equal((await auditsFor('inquiry_response_business_days')).length, 0);
    assert.equal(await settings.getSetting('inquiry_response_business_days'), 5);
  });
});
