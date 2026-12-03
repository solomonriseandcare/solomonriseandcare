// Shared set-up for the email lane's tests (final polish R11, R12, R15): one real
// (non-example) published project from the demo seed, people who wrote in, follows,
// and approved entries at chosen moments. Not a test file itself (no .test.js).

// Used by project-updates.test.js, unsubscribe.test.js and news-consent.test.js. Each
// helper takes the caller's `db`, so it works on whatever database that test file
// created; nothing here creates a database or an app.
import { randomUUID } from 'node:crypto';

export const REAL_SLUG = 'solar-classroom-and-teacher-training';

// Writes a setting straight to the table and clears the app's settings cache so the
// change is seen at once (the settings service would also audit it, which these
// fixtures do not need).
async function setSetting(db, key, value) {
  const { clearSettingsCache } = await import('../../src/services/settings.js');
  await db.raw(`insert into settings (key, value) values (?, ?::jsonb) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)]);
  clearSettingsCache();
}
export { setSetting };

/**
 * Turn the demo seed's solar-classroom project into a real one (as on production, where
 * example data is hidden), with every approved entry moved into the past so a test
 * decides which entries are new.
 * @returns {Promise<{id: number, name: string, slug: string, template: object, metricId: number}>}
 */
export async function makeRealProject(db) {
  const p = await db('projects').where({ slug: REAL_SLUG }).first('id', 'name', 'slug');
  const reportIds = await db('field_reports').where({ project_id: p.id }).pluck('id');
  await db('projects').where({ id: p.id }).update({ is_example: false });
  await db('field_reports').whereIn('id', reportIds).update({ is_example: false, reviewed_at: new Date('2020-01-01T00:00:00Z') });
  await db('media').whereIn('report_id', reportIds).update({ is_example: false });
  await db('consent_records').whereIn('report_id', reportIds).update({ is_example: false });
  await setSetting(db, 'show_example_data', false);
  const template = await db('field_reports').whereIn('id', reportIds).where({ status: 'approved' }).whereNot('entry_type', 'story').whereNot('entry_type', 'photos').first('*');
  const metric = await db('metric_definitions').where({ key: 'people_served' }).first('id');
  return { id: Number(p.id), name: p.name, slug: p.slug, template, metricId: Number(metric.id) };
}

/**
 * A new approved entry on the project, approved at `at`, with one public figure, and
 * staff-only details (a note, GPS, a review comment) that must never reach an email.
 */
// The STAFF-ONLY markers and the exact GPS are planted on purpose: email tests search
// every rendered email for them, and any match is a privacy leak.
export async function approveEntry(db, project, at, { value = 12, note = 'STAFF-ONLY-NOTE-5521', type = 'people_served' } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    ...project.template,
    id,
    entry_type: type,
    status: 'approved',
    reviewed_at: at,
    visit_date: at.toISOString().slice(0, 10),
    note,
    review_comment: 'STAFF-ONLY-REVIEW-5521',
    gps_lat: -9.4355211,
    gps_lon: 159.9555211,
    gps_accuracy_m: 5,
    gps_status: 'captured',
    created_at: undefined,
    updated_at: undefined,
  });
  await db('field_metric_values').insert({ report_id: id, metric_definition_id: project.metricId, value });
  return id;
}

let n = 0;
/**
 * A person who wrote in: a contact record with one person.
 * @returns {Promise<{recordId: number, contactId: number, email: string}>}
 */
export async function makePerson(db, { email, name = 'Ana Follower', optIn = false, isExample = false } = {}) {
  n += 1;
  const address = email ?? `person-${process.pid}-${n}@srca-mail-test.org`;
  const [record] = await db('crm_records')
    .insert({ display_name: name, record_kind: 'individual', relationship_type: 'donor', country_code: 'SB', is_example: isExample })
    .returning('id');
  const [contact] = await db('crm_contacts')
    .insert({
      record_id: record.id,
      name,
      email: address,
      is_primary: true,
      newsletter_opt_in: optIn,
      newsletter_opt_in_at: optIn ? new Date('2026-11-02T10:00:00Z') : null,
      newsletter_opt_in_source: optIn ? 'form' : null,
    })
    .returning('id');
  await db('crm_contact_emails').insert({ record_id: record.id, email: address, is_primary: true });
  return { recordId: Number(record.id), contactId: Number(contact.id), email: address };
}

/** Follow a project, with the watermark set to `since`. */
// last_sent_through is the follower's watermark: only entries approved after it are
// news to them, so a test sets it to decide which entries an update includes.
export async function follow(db, { projectId, contactId, since }) {
  const [row] = await db('project_followers').insert({ project_id: projectId, contact_id: contactId, last_sent_through: since, created_at: since }).returning('id');
  return Number(row.id);
}
