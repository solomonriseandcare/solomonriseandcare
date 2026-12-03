// Check-ins written straight into the run's database for the field app specs (a
// documented exception to "the database is only read", docs/CONVENTIONS.md, field app
// test hooks): the admin's project page makes them, but the field specs are about what
// the phone does with them. Each type is stored the way the project page stores it
// (src/services/checkins.js checkinFormOf): a Story is entry type `story`; Photos is a
// visit that asks for photos and nothing else; anything else is an Entry.
//
//   const c = await addCheckin(projectId, { name: 'Monthly update (test)', form: 'entry', schedule: 'monthly', dueDates: [today] });
//   … c.ruleId, c.checkinIds[0] …
//   await removeCheckins([c.ruleId]);   // test.afterAll: the rule, its dates and any links

import { query } from './db.js';

/**
 * Add one check-in (a rule) to a project, with the dates given already written (as the
 * nightly generator would), and return its ids.
 * @param {number|string} projectId
 * metricIds: numbers an older Entry rule asks for of its own (never on Photos or Story).
 * @param {{name: string, form: 'entry'|'photos'|'story', schedule?: 'once'|'weekly'|'monthly'|'quarterly',
 *   every?: number, dueDates: string[], photosRequired?: number, reportRequired?: boolean, metricIds?: number[]}} c
 * @returns {Promise<{ruleId: number, checkinIds: number[]}>}
 */
export async function addCheckin(projectId, { name, form, schedule = 'once', every = 1, dueDates, photosRequired, reportRequired = false, metricIds = [] }) {
  const entryType = form === 'story' ? 'story' : 'visit';
  const photos = form === 'photos' ? Math.max(1, photosRequired ?? 1) : (photosRequired ?? 0);
  const [rule] = await query(
    `insert into project_checkin_rules (project_id, name, entry_type, schedule, interval_count, photos_required, report_required, start_date, sort_order)
     values ($1, $2, $3, $4, $5, $6, $7, $8::date, 50) returning id`,
    [projectId, name, entryType, schedule, every, photos, form === 'photos' ? false : reportRequired, dueDates[0]],
  );
  if (form === 'entry') {
    for (const m of metricIds) await query('insert into project_checkin_rule_metrics (rule_id, metric_definition_id) values ($1, $2)', [rule.id, m]);
  }
  const checkinIds = [];
  for (const due of dueDates) {
    const [row] = await query('insert into checkins (rule_id, due_date) values ($1, $2::date) returning id', [rule.id, due]);
    checkinIds.push(row.id);
  }
  return { ruleId: rule.id, checkinIds };
}

/**
 * Take check-ins added by addCheckin away again, with the links posts made to them, so
 * later specs on the same project (offline.spec.js counts its due check-ins) never see
 * them. The posts themselves stay.
 * @param {number[]} ruleIds
 */
export async function removeCheckins(ruleIds) {
  if (!ruleIds.length) return;
  // The links go first: field_report_checkins has no cascade on its check-in, while the
  // check-ins themselves go with their rule (on delete cascade).
  await query('delete from field_report_checkins where checkin_id in (select id from checkins where rule_id = any($1::bigint[]))', [ruleIds]);
  await query('delete from project_checkin_rules where id = any($1::bigint[])', [ruleIds]);
}
